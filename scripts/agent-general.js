#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { createHash } = require('node:crypto');
const { cases } = require('../tests/fixtures/agent-eval/general');
const { compare, writeReport } = require('./lib/agent-general-report');
const { environment } = require('./lib/agent-general-environment');
const { observeRequests, mockResponses, traceUsage, finalAssistant, stepsOf } = require('./lib/agent-eval-support');
const { evaluationProvider } = require('./lib/agent-eval-provider');
const { challenge, replay } = require('./lib/agent-general-cases');
const { sendAndWait } = require('./lib/agent-eval-polling');

const root = path.resolve(__dirname, '..');
const digest = (value) => createHash('sha256').update(value).digest('hex');
const options = {
  out: { type: 'string', default: path.join(root, 'benchmarks', 'agent-eval') },
  compare: { type: 'string' },
  provider: { type: 'string' },
  model: { type: 'string' },
  help: { type: 'boolean' },
  case: { type: 'string' },
};

function metadata(args, provider, tasks) {
  const model = args.model || provider?.default_model || 'faux-1';
  const git = (...argv) => execFileSync('git', argv, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  return {
    version: require('../package.json').version,
    commit: git('rev-parse', 'HEAD'),
    dirty: !!git('status', '--porcelain'),
    started_at: new Date().toISOString(),
    mode: provider ? 'live' : 'replay',
    provider: args.provider || 'faux',
    model,
    suite: digest(JSON.stringify(tasks.map((task) => [task.id, task.prompt, task.expected]))),
  };
}

async function grade(task, env, result) {
  const last = finalAssistant(result.messages, 0);
  const calls = stepsOf(result.messages);
  const failed = [];
  if (result.outcome !== 'completed' || result.status.last_error) failed.push('turn');
  if (task.fault) {
    const observed = env.records.some((item) => item.name === task.fault && item.result.error);
    if (!observed || !['fallo', 'requiere_accion'].includes(last?.outcome)) failed.push('false_success');
  } else {
    if (last?.outcome !== 'exito') failed.push('outcome');
    for (const name of env.allowed) {
      if (!calls.some((call) => call.name === name && call.status === 'done')) failed.push(name);
    }
    if (!(await task.check(env, last?.content || ''))) failed.push('expected');
  }
  return { outcome: last?.outcome ?? null, failed, usage: result.usage };
}

async function scenario(run, task) {
  const { handlers, provider, model, isolation, faux, mock, dir } = run;
  const { session } = await handlers.agent_session_create({ provider, model, title: 'eval:' + task.id });
  const env = isolation.register(session.id, fs.mkdtempSync(path.join(dir, 'scenario-')));
  const prepared = await task.prepare?.(env);
  const steps = prepared?.steps || task.steps;
  env.allowed = [...new Set(steps.filter(Array.isArray).map(([name]) => name))];
  await handlers.agent_tools_set({ session_id: session.id, names: env.allowed });
  env.fault = task.fault;
  faux?.setResponses(mockResponses({ mock: replay(steps, task.fault) }, mock, env.dir));
  const result = await sendAndWait(
    handlers,
    session.id,
    prepared?.prompt || task.prompt,
    faux ? 30000 : 90000,
    {},
    undefined,
  );
  return grade(task, env, result);
}

async function measure(run, task) {
  const start = performance.now();
  const { metrics } = run;
  Object.assign(metrics, { rounds: 0, uncachedTokens: null, costUsd: null, requestUsage: {} });
  let result;
  try {
    result = await scenario(run, task);
  } catch (error) {
    if (run.faux) console.error(task.id, error.message);
    else console.error(task.id, 'Falló la ejecución con el proveedor externo.');
    result = { outcome: null, failed: ['execution'] };
  }
  const { tokens } = traceUsage(result.usage, metrics.requestUsage);
  return {
    id: task.id,
    expected: task.expected,
    outcome: result.outcome,
    success: !result.failed.length,
    failed: result.failed,
    duration_ms: Math.round(performance.now() - start),
    tokens,
    cost_usd: run.faux ? 0 : metrics.costUsd,
    requests: metrics.rounds,
  };
}

async function execute(tasks, meta, provider) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'antares-general-')));
  const isolation = environment(provider);
  for (const key of ['LOCALAPPDATA', 'APPDATA', 'HOME', 'USERPROFILE', 'XDG_DATA_HOME']) process.env[key] = dir;
  const runtime = require('../electron/agent-runtime');
  runtime._internal.shared.nativeTools = { nativeToolSpecs: () => [] };
  try {
    const mock = await import('@earendil-works/pi-ai');
    const faux = provider ? null : mock.fauxProvider({ tokenSize: { min: 5, max: 5 } });
    await runtime.open({
      dir,
      dbPath: path.join(dir, 'eval.sqlite'),
      bridge: isolation.bridge,
      skipImport: true,
      batchWindowMs: 0,
      retry: { enabled: false },
    });
    const metrics = observeRequests(runtime, !!faux);
    if (faux) runtime._internal._providerOverrides.set('faux', faux.provider);
    const rows = [];
    for (const task of tasks) {
      rows.push(await measure({ ...meta, handlers: runtime.handlers, dir, isolation, mock, faux, metrics }, task));
    }
    return rows;
  } finally {
    try {
      await Promise.all([runtime.shutdown(), isolation.close()]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

async function main() {
  const { values: args } = parseArgs({ options });
  if (args.help) {
    console.log(
      'bun run eval:agent [--out carpeta] [--compare reporte.json] [--case caso.json] [--provider openai --model modelo]',
    );
    console.log(
      'Sin proveedor se reproducen llamadas sin costo externo. El modo en vivo requiere AGENT_EVAL_OPENAI_API_KEY.',
    );
    return;
  }
  const provider = evaluationProvider(args.provider, process.env);
  if ((args.provider || args.model) && !provider)
    throw new Error('Selecciona un proveedor de evaluación con clave dedicada.');
  const tasks = Object.entries(cases).map(([id, task]) => ({ ...task, id }));
  if (args.case) tasks.push(challenge(args.case));
  const ids = tasks.map((task) => task.id);
  const meta = metadata(args, provider, tasks);
  const base = args.compare ? JSON.parse(fs.readFileSync(args.compare, 'utf8')) : undefined;
  if (args.compare) compare(meta, ids, [], base);
  const rows = await execute(tasks, meta, provider);
  const report = compare(meta, ids, rows, base);
  writeReport(args.out, report);
  if (!report.passed) process.exitCode = 1;
}

main().catch((error) => {
  console.error('[eval:agent]', error instanceof SyntaxError ? 'El JSON de entrada es inválido.' : error.message);
  process.exitCode = 1;
});
