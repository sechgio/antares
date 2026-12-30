'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { requestKind, usageCounts } = require('../../electron/agent-cache-telemetry');

const ELECTRON_PROFILE = 'ANTARES_AGENT_EVAL_ELECTRON_PROFILE';

function currentTurn(messages, afterTs) {
  const start = messages.findLastIndex((message) => message.role === 'user');
  return messages.slice(start + 1).filter((message) =>
    message.role === 'assistant' && !message.partial && !message.notice && (message.ts || 0) >= afterTs);
}

function finalAssistant(messages, afterTs) {
  const last = currentTurn(messages, afterTs).at(-1);
  return last?.content?.trim() && !last.tool_calls?.length ? last : null;
}

function toolTrace(messages) {
  const results = new Map();
  for (const [index, message] of messages.entries()) {
    if (message.role === 'tool_result' && message.tool_use_id) results.set(message.tool_use_id, index);
  }
  const steps = [];
  const confirmed = new Set();
  for (const [index, message] of messages.entries()) {
    for (const call of message.tool_calls || []) {
      const resultIndex = results.get(call.id);
      const result = resultIndex > index ? messages[resultIndex] : null;
      const at = result?.ts;
      const status = call.status || (at ? 'done' : 'queued');
      if (message.role === 'assistant' && status === 'done' && result?.name === call.name) confirmed.add(result);
      steps.push({
        name: call.name,
        status,
        ms: at && message.ts ? Math.max(0, at - message.ts) : null,
      });
    }
  }
  const evidence = messages.filter((message) => message.role !== 'tool_result' || confirmed.has(message));
  return { steps, evidence };
}

function stepsOf(messages) {
  return toolTrace(messages).steps;
}

function usageOf(rawUsage) {
  if (!rawUsage) return null;
  return {
    input: Number(rawUsage.input) || 0,
    output: Number(rawUsage.output) || 0,
    cached: Number(rawUsage.cached) || 0,
    context: Number(rawUsage.context) || 0,
    cost: Number(rawUsage.cost) || 0,
    compactions: Number(rawUsage.compactions) || 0,
  };
}

function traceUsage(rawUsage, requestUsage) {
  const usage = usageOf(rawUsage);
  const recorded = Object.values(requestUsage || {}).filter(({ responses }) => responses > 0);
  const projectedPrompt = Number(rawUsage?.prompt) || (usage && usage.input + usage.cached);
  const recordedTokens = recorded.reduce((sum, counts) => sum + counts.input + counts.output + counts.cache_read + counts.cache_write, 0);
  return {
    usage,
    request_usage: requestUsage ? structuredClone(requestUsage) : null,
    tokens: recorded.length ? recordedTokens : usage ? projectedPrompt + usage.output : null,
  };
}

function traceMetrics(elapsedMs, approvalWaitMs, rounds, uncachedTokens, costUsd) {
  return {
    duration_ms: elapsedMs,
    approval_wait_ms: approvalWaitMs,
    human_wait_ms: 0,
    execution_ms: elapsedMs - approvalWaitMs,
    model_rounds: rounds ?? null,
    uncached_tokens: uncachedTokens ?? null,
    cost_usd: costUsd ?? null,
  };
}

async function grantInputs(task, handlers, bridge, sessionId, workspace, inputs) {
  if (task.attachFiles) {
    const paths = [...inputs.keys()].map((name) => path.join(workspace, name));
    require('../../electron/path-allowlist').registerAllowedReadPaths(paths);
    const selected = await handlers.agent_attach({ paths });
    return selected.attachments.map(({ id }) => id);
  }
  if (inputs.size) {
    const grant = await bridge('agent_internal_grants_add', { session_id: sessionId, paths: [], folders: [workspace] });
    if (!grant.workspace) throw new Error(grant.rejected?.[0]?.reason || 'No se pudo adjuntar la carpeta de prueba');
  }
  return undefined;
}

function inputsUnchanged(task, workspace, inputs) {
  const entries = fs.readdirSync(workspace, { withFileTypes: true });
  if (!task.attachFiles && entries.length !== inputs.size) return false;
  return [...inputs].every(([name, original]) => {
    const input = entries.find((entry) => entry.name === name);
    return input?.isFile() && original.equals(fs.readFileSync(path.join(workspace, name)));
  });
}

async function isolateElectron(dataDir) {
  if (!process.versions.electron) return;
  const { app } = require('electron');
  const profile = process.env[ELECTRON_PROFILE] || dataDir;
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  await app.whenReady();
}

function launchElectron(script, args) {
  const electron = require('electron');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-eval-electron-'));
  try {
    const run = spawnSync(electron, [script, ...args], {
      env: { ...process.env, [ELECTRON_PROFILE]: profile },
      stdio: 'inherit',
      windowsHide: true,
    });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10 });
  }
}

function exitElectron() {
  if (process.versions.electron) require('electron').app.exit(process.exitCode || 0);
}

function observeRequests(runtime, simulated) {
  const { models } = runtime._internal.shared.state;
  const metrics = { simulated, rounds: 0, requestUsage: {} };
  const setProvider = models.setProvider.bind(models);
  const observe = (stream) => (...args) => {
    const requestUsage = metrics.requestUsage;
    const kind = requestKind(args[2]);
    requestUsage[kind] ||= { requests: 0, responses: 0, ...usageCounts() };
    const counts = requestUsage[kind];
    counts.requests++;
    metrics.rounds++;
    const events = stream(...args);
    void events.result().then(({ usage }) => {
      if (!usage) return;
      const { input, output, cache_read, cache_write } = usageCounts(usage);
      const uncachedInput = simulated ? Math.max(input, cache_write) : input + cache_write;
      counts.responses++;
      counts.input += uncachedInput - cache_write;
      counts.output += output;
      counts.cache_read += cache_read;
      counts.cache_write += cache_write;
      if (requestUsage !== metrics.requestUsage) return;
      metrics.uncachedTokens = (metrics.uncachedTokens || 0) + uncachedInput + output;
      if (!simulated && usage.cost?.total > 0) metrics.costUsd = (metrics.costUsd || 0) + usage.cost.total;
    }).catch(() => console.warn('No se pudo registrar el consumo de la evaluación.'));
    return events;
  };
  models.setProvider = (provider) => setProvider({
    ...provider,
    stream: observe(provider.stream.bind(provider)),
    streamSimple: observe(provider.streamSimple.bind(provider)),
  });
  return metrics;
}

function mockResponses(task, mock, workspace) {
  if (typeof task.mock === 'function') return task.mock(mock, workspace);
  return task.mock.map((turn, index) => {
    const response = () => typeof turn === 'string'
      ? mock.fauxAssistantMessage(turn)
      : mock.fauxAssistantMessage([mock.fauxToolCall(...turn, { id: `eval-${index}` })], { stopReason: 'toolUse' });
    // @external(Pi) Pi asigna la hora al crear el mensaje. Los turnos posteriores descartan respuestas anteriores al envío.
    return task.steps ? response : response();
  });
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  if (!sorted.length) return null;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function perCorrectDelivery(runs, field, succeeded) {
  const values = runs.map((run) => run[field]);
  if (!succeeded || values.some((value) => !Number.isFinite(value))) return null;
  return values.reduce((sum, value) => sum + value, 0) / succeeded;
}

function summarizeRuns(results) {
  const byTask = new Map();
  for (const result of results) byTask.set(result.id, [...(byTask.get(result.id) || []), result]);
  return Object.fromEntries([...byTask].map(([id, runs]) => {
    const correct = runs.filter((run) => run.success);
    const times = correct.map((run) => run.correct_delivery_ms).filter(Number.isFinite).sort((a, b) => a - b);
    return [id, {
      runs: runs.length,
      succeeded: correct.length,
      median_correct_delivery_ms: median(times),
      p95_correct_delivery_ms: times[Math.ceil(times.length * 0.95) - 1] ?? null,
      median_model_rounds: median(correct.map((run) => run.model_rounds)),
      uncached_tokens_per_correct_delivery: perCorrectDelivery(runs, 'uncached_tokens', correct.length),
      cost_per_correct_delivery_usd: perCorrectDelivery(runs, 'cost_usd', correct.length),
    }];
  }));
}

function summaryLines(byTask) {
  return Object.entries(byTask).map(([id, item]) =>
    `[agent-eval] ${id}: ${item.succeeded}/${item.runs} correctas, mediana ${item.median_correct_delivery_ms ?? '-'}ms, ` +
    `p95 ${item.p95_correct_delivery_ms ?? '-'}ms, ${item.median_model_rounds ?? '-'} rondas, ${item.uncached_tokens_per_correct_delivery ?? '-'} tokens sin caché ` +
    `y ${item.cost_per_correct_delivery_usd ?? '-'} USD por entrega correcta`);
}

function traceLine(trace) {
  return `[agent-eval]   ${trace.success ? `ok, entrega correcta en ${trace.correct_delivery_ms}ms` : 'falló'} ` +
    `(${trace.status}) en ${trace.duration_ms}ms, ` +
    `${trace.step_count} pasos, ${trace.tokens ?? 'sin uso'} tokens, ${trace.approvals_requested} aprobaciones`;
}

function withTaskTools(call, currentTask) {
  return async (method, params) => {
    if (method !== 'agent_internal_tools') return call(method, params);
    const request = { ...params };
    delete request.revision;
    const task = currentTask();
    const result = await call(method, request);
    return task?.tools ? { ...result, tools: task.tools(result.tools) } : result;
  };
}

module.exports = {
  summarizeRuns,
  summaryLines,
  traceLine,
  withTaskTools,
  currentTurn,
  finalAssistant,
  toolTrace,
  stepsOf,
  usageOf,
  traceUsage,
  traceMetrics,
  grantInputs,
  inputsUnchanged,
  isolateElectron,
  launchElectron,
  exitElectron,
  observeRequests,
  mockResponses,
};
