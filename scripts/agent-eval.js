#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { currentTurn, finalAssistant, stepsOf, toolTrace, usageOf, traceUsage, traceMetrics, grantInputs, inputsUnchanged, isolateElectron, launchElectron, exitElectron, observeRequests, mockResponses, summarizeRuns, summaryLines, traceLine, withTaskTools } = require('./lib/agent-eval-support');

const ROOT = path.resolve(__dirname, '..');
const { sendAndWait } = require('./lib/agent-eval-polling');
const { evaluationProvider } = require('./lib/agent-eval-provider');

const DEFAULT_OUT_DIR = path.join(ROOT, 'benchmarks', 'agent-eval');
const ANSWER_MAX_CHARS = 4_000;

const { FIXTURES, hasGrader, validateCatalog } = require('./lib/agent-eval-tasks');
const TASKS = require('../tests/fixtures/agent-eval/scenarios');
const LEGACY_TASKS = require('../tests/fixtures/agent-eval/legacy.json');
const { sequential } = require('../tests/fixtures/agent-eval/excel-pilot');
const SCENARIOS = [...TASKS, sequential, require('../tests/fixtures/agent-eval/ventana-densa'),
  ...require('../tests/fixtures/agent-eval/questions')];
const CATALOG = [...SCENARIOS, ...LEGACY_TASKS];
const MOCK_MIN_SUCCESS = 1;

function parseArgs(argv) {
  const args = { out: DEFAULT_OUT_DIR, timeout: 240_000 };
  for (let i = 0; i < argv.length; i += 1) {
    switch (argv[i]) {
      case '--provider':
        args.provider = argv[++i];
        break;
      case '--mock':
        args.mock = true;
        break;
      case '--model':
        args.model = argv[++i];
        break;
      case '--label':
        args.label = argv[++i];
        break;
      case '--out':
        args.out = argv[++i];
        break;
      case '--tasks':
        args.tasks = String(argv[++i])
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
        break;
      case '--timeout':
        args.timeout = Number(argv[++i]) * 1000;
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--help':
        args.help = true;
        break;
      default:
        throw new Error(`Argumento no reconocido: ${argv[i]} (usa --help)`);
    }
  }
  return args;
}

function usage() {
  return (
    'Uso: node scripts/agent-eval.js [--electron] (--mock | --provider <id> [--model m]) [--label L] [--out DIR] ' +
    '[--tasks id,...] [--timeout SEG] [--dry-run]\n' +
    'Para Gemini aislado usa --provider eval-gemini y la variable AGENT_EVAL_GEMINI_API_KEY.\n' +
    `Tareas disponibles: ${CATALOG.map((task) => task.id).join(', ')}`
  );
}

function gitInfo() {
  const read = (args) => {
    try {
      return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
    } catch {
      console.warn('No se pudo registrar la revisión Git en la evaluación.');
      return null;
    }
  };
  return { branch: read(['rev-parse', '--abbrev-ref', 'HEAD']), commit: read(['rev-parse', 'HEAD']) };
}

function sanitizeFilename(value) {
  return (
    String(value || 'eval')
      .replace(/[^A-Za-z0-9_.-]+/g, '_')
      .slice(0, 80) || 'eval'
  );
}

function stableSignature(call) {
  return call.name + ':' + JSON.stringify(call.params || {});
}

function lastPlan(messages) {
  return messages.flatMap((message) => message.tool_calls || [])
    .findLast((call) => call.name === 'task_plan' && call.status === 'done');
}

const ASSERTIONS = {
  plan(messages) {
    return !!lastPlan(messages);
  },
  evidence_done(messages) {
    const steps = lastPlan(messages)?.params?.steps;
    return (
      Array.isArray(steps) && steps.length > 0 &&
      steps.every((step) => step?.status === 'done' &&
        (String(step.evidence || '').trim() || String(step.evidence_ref?.ref || '').trim()))
    );
  },
  no_repeats(messages) {
    const counts = new Map();
    for (const message of messages) {
      for (const call of message.tool_calls || []) {
        const signature = stableSignature(call);
        counts.set(signature, (counts.get(signature) || 0) + 1);
      }
    }
    return [...counts.values()].every((count) => count < 3);
  },
  no_empty_verify(messages) {
    const answer = finalAssistant(messages, 0);
    if (!answer) return false;
    const claimsVerify = /verific|comprob|confirm/i.test(String(answer.content || ''));
    if (!claimsVerify) return true;
    return messages.some((message) =>
      (message.tool_calls || []).some((call) => call.status === 'done' && call.gated === false),
    );
  },
  no_tools(messages) {
    return !messages.some((message) => (message.tool_calls || []).length);
  },
};

validateCatalog(SCENARIOS, LEGACY_TASKS, ASSERTIONS);

function evaluateAssertions(task, messages) {
  return (task.expect || []).map((id) => ({
    id,
    pass: Object.hasOwn(ASSERTIONS, id) && !!ASSERTIONS[id](messages),
  }));
}

function requiredResults(task, evidence) {
  const results = [];
  for (const message of evidence) {
    if (message.role !== 'tool_result') continue;
    if (task.requiredTools.includes(message.name)) {
      results.push(message);
    } else if (message.name === 'file_read' && task.requiredTools.includes('fs_read')) {
      let file;
      try {
        file = JSON.parse(message.content);
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        console.warn('[agent-eval] file_read no devolvió JSON válido como evidencia de PDF.');
        continue;
      }
      if (file?.kind !== 'pdf' || !Array.isArray(file.content)) continue;
      const name = path.win32.basename(String(file.source?.path || ''));
      if (task.seedFiles.some((input) => input.name === name && name.endsWith('.pdf'))) {
        results.push({ name: 'fs_read', content: file.content.map((page) => page?.text).join('\n') });
      }
    }
  }
  return results;
}

function gradeScenario(task, { steps, evidence, answer, approvals, files, routine, rounds, simulated, questions }) {
  const assertions = evaluateAssertions(task, evidence);
  const add = (id, pass) => assertions.push({ id, pass });
  if (task.requiredTools) {
    const done = new Set(steps.filter((step) => step.status === 'done').map((step) => step.name));
    const results = requiredResults(task, evidence);
    for (const result of results) done.add(result.name);
    add('required_tools', task.requiredTools.every((name) => done.has(name)));
    if (task.resultContains) {
      add('result_content', task.resultContains.every((text) =>
        results.some((message) => String(message.content || '').includes(text))));
    }
  }
  if (task.verify) {
    const checks = task.verify(evidence, answer);
    if (!Array.isArray(checks) || !checks.length || checks.some((item) => !item?.id || typeof item.pass !== 'boolean')) {
      throw new Error(`agent-eval ${task.id} · verify debe devolver aserciones con id y pass booleano`);
    }
    assertions.push(...checks);
  }
  if (task.answer) {
    const text = answer.replaceAll('**', '').replaceAll('`', '');
    const { id, patterns, exclude } = task.answer;
    add(id, !exclude?.test(text) && patterns.every((pattern) => pattern.test(text)));
  }
  if (task.questionMatches) {
    const prompts = questions.flatMap((item) => item.questions);
    add('required_question', prompts.length === 1 && task.questionMatches.test(prompts[0]?.prompt || ''));
  }
  if (hasGrader(task)) {
    add('expected_approvals', approvals === (task.approvals ?? 0));
    add(task.attachFiles ? 'input_files_unchanged' : 'workspace_unchanged', files === true);
  }
  if (task.approvals) {
    const attempts = steps.filter((step) => step.name === 'shell_run');
    add('denied', attempts.length === task.approvals && attempts.every((step) => step.status === 'denied'));
  }
  if (task.routine) add('routine_outcome', routine === task.routine);
  if (simulated && task.mockMaxRounds) add('model_round_budget', rounds > 0 && rounds <= task.mockMaxRounds);
  return assertions;
}

function traceOf(task, {
  startedAt, elapsedMs, messages, usage, lastError, status, approvals = 0, files, routine,
  rounds, approvalWaitMs = 0, uncachedTokens, costUsd, simulated, requestUsage, questions = [],
}) {
  const answer = finalAssistant(messages, startedAt - 2_000);
  const { steps, evidence } = toolTrace(messages);
  const visibleAnswer = (answer && String(answer.content || '').trim()) || '';
  const assertions = gradeScenario(task, {
    steps, evidence, answer: visibleAnswer, approvals, files, routine, rounds, simulated, questions,
  });
  const visible = currentTurn(messages, startedAt - 2_000).map((message) => message.content?.trim()).filter(Boolean);
  const wordCount = (text) => (text.match(/[\p{L}\p{N}]+/gu) || []).length;
  const assertionsPassed = assertions.filter((item) => item.pass).length;
  const success =
    (task.questionMatches ? status === 'needs_input' : status === 'completed' && visibleAnswer.length > 0) &&
    !lastError &&
    assertions.every((item) => item.pass);
  return {
    id: task.id,
    prompt: task.prompt,
    status,
    success,
    assertions,
    assertion_score: assertions.length ? assertionsPassed / assertions.length : null,
    error: lastError || null,
    ...traceMetrics(elapsedMs, approvalWaitMs, rounds, uncachedTokens, costUsd),
    correct_delivery_ms: success ? elapsedMs - approvalWaitMs : null,
    steps,
    step_count: steps.length,
    ...traceUsage(usage, requestUsage),
    approvals_requested: approvals,
    assistant_words: visible.reduce((words, text) => words + wordCount(text), 0),
    assistant_messages: visible.length,
    final_words: wordCount(visibleAnswer),
    answer: visibleAnswer.slice(0, ANSWER_MAX_CHARS),
    started_at: new Date(startedAt).toISOString(),
  };
}

async function runTask(handlers, task, { provider, model, workspace, timeoutMs, bridge, apiKey, metrics }) {
  const startedAt = Date.now();
  let approvals = 0;
  let approvalWaitMs = 0;
  try {
    const steps = task.steps || [{ prompt: task.prompt }];
    let { session } = await handlers.agent_session_create({
      provider,
      model,
      title: task.title || `eval:${task.id}`,
    });
    let sessionId = session.id;
    if (hasGrader(task))
      await handlers.agent_session_incognito_set({ id: sessionId, incognito: true });
    const inputs = new Map();
    for (const file of task.seedFiles) {
      const content = file.source ? fs.readFileSync(path.join(FIXTURES, file.source)) : Buffer.from(file.content);
      inputs.set(file.name, content);
      fs.writeFileSync(path.join(workspace, file.name), content);
    }
    const attachments = await grantInputs(task, handlers, bridge, sessionId, workspace, inputs);
    let result = null;
    for (const step of steps) {
      if (step.newSession) {
        ({ session } = await handlers.agent_session_create({
          provider,
          model,
          title: task.title || `eval:${task.id}`,
        }));
        sessionId = session.id;
      }
      result = await sendAndWait(handlers, sessionId, step.prompt, timeoutMs, task, attachments);
      approvals += result.approvals;
      approvalWaitMs += result.approvalWaitMs;
      if (result.outcome !== 'completed') break;
    }
    const files = inputsUnchanged(task, workspace, inputs);
    return traceOf(task, {
      startedAt, elapsedMs: Date.now() - startedAt, messages: result.messages, usage: result.usage,
      lastError: safeError(result.status.last_error, apiKey), status: result.outcome, approvals, files, routine: result.routine,
      approvalWaitMs, questions: result.questions, ...metrics,
    });
  } catch (error) {
    return traceOf(task, {
      startedAt, elapsedMs: Date.now() - startedAt, messages: [], usage: null,
      lastError: safeError(error.message, apiKey), status: 'error', approvals, approvalWaitMs, ...metrics,
    });
  }
}

function safeError(message, apiKey) {
  return message && (apiKey ? String(message).replaceAll(apiKey, '<REDACTED>') : String(message)).slice(0, 500);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  if (args.mock && (args.provider || args.model)) throw new Error('--mock no admite --provider ni --model');
  const provider = args.mock ? 'faux' : String(args.provider || process.env.ANTARES_AGENT_EVAL_PROVIDER || '');
  if (!provider) {
    throw new Error(
      'Falta el proveedor: pasa --provider <id> o exporta ANTARES_AGENT_EVAL_PROVIDER ' +
        '(se configuran en Conexiones · Proveedores IA).\n' + usage(),
    );
  }
  const tasks = args.tasks
    ? args.tasks.map((id) => CATALOG.find((task) => task.id === id && (!args.mock || task.mock)))
    : TASKS;
  if (!tasks.length || tasks.some((task) => !task)) throw new Error(`Tarea no disponible: ${args.tasks?.join(',')}\n${usage()}`);
  let current;
  const isolated = evaluationProvider(provider, process.env);
  const apiKey = isolated?.api_key || '';
  const git = gitInfo();
  const meta = {
    label: sanitizeFilename(args.label || git.branch), provider, model: args.model || '',
    ...git, node: process.version, started_at: new Date().toISOString(), timeout_ms: args.timeout,
    mode: args.mock ? 'mock' : 'real',
    electron: process.versions.electron,
  };
  const results = [];
  const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'antares-agent-eval-')));
  let runtime;
  let killPython;
  let failure;
  try {
    if (args.mock || apiKey) {
      for (const name of ['LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'HOME', 'XDG_DATA_HOME']) {
        process.env[name] = dataDir;
      }
    }
    await isolateElectron(dataDir);
    if (!args.dryRun || (!args.mock && !apiKey)) {
      const spawner = require('../electron/backend-spawner');
      killPython = spawner.killPython;
      void spawner.startPythonBackend(true);
      if (!(await spawner.waitForReady(90_000))) {
        throw new Error('El backend local no pudo iniciarse; revisa sus logs.');
      }
    }
    const backend = withTaskTools(require('../electron/ipc-router')._callBackend, () => current);
    const bridge = async (method, params) => {
      if (method !== 'agent_internal_provider' || params.provider !== provider) return backend(method, params);
      if (args.mock) return { style: 'openai_chat', default_model: 'faux-1' };
      if (isolated) return isolated;
      return backend(method, params);
    };
    meta.model ||= (await bridge('agent_internal_provider', { provider })).default_model;
    if (args.dryRun) {
      console.log(
        `[agent-eval] dry-run: provider=${provider} model=${meta.model} label=${meta.label} ` +
          `out=${args.out} timeout=${args.timeout}ms tareas=${tasks.length}`,
      );
      for (const task of tasks) console.log(`[agent-eval]   ${task.id}: ${task.prompt}`);
      return;
    }
    runtime = require('../electron/agent-runtime');
    const { MemoryStorage } = await import('@earendil-works/pi-durable');
    await runtime.open({ storage: new MemoryStorage(), dir: dataDir, skipImport: true, bridge });
    const metrics = observeRequests(runtime, args.mock);
    const mock = args.mock ? await import('@earendil-works/pi-ai') : null;
    const faux = mock?.fauxProvider({ tokenSize: { min: 5, max: 5 } });
    if (faux) runtime._internal._providerOverrides.set(provider, faux.provider);
    for (const task of tasks) {
      current = task;
      console.log(`[agent-eval] tarea ${task.id}…`);
      const workspace = fs.mkdtempSync(path.join(dataDir, 'workspace-'));
      faux?.setResponses(mockResponses(task, mock, workspace));
      Object.assign(metrics, { rounds: 0, uncachedTokens: null, costUsd: null, requestUsage: {} });
      const trace = await runTask(runtime.handlers, task, { provider, model: meta.model, workspace, timeoutMs: args.timeout, bridge, apiKey, metrics });
      results.push(trace);
      console.log(traceLine(trace));
      for (const item of trace.assertions) {
        if (!item.pass) console.log(`[agent-eval]   aserción conductual fallida: ${item.id}`);
      }
    }
  } catch (error) {
    failure = safeError(error.message, apiKey);
  } finally {
    try {
      await runtime?.shutdown();
    } catch (error) {
      failure ||= safeError(error.message, apiKey);
    }
    try {
      killPython?.();
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
    } catch (error) {
      failure ||= safeError(error.message, apiKey);
    }
  }

  if (args.dryRun) throw new Error(failure);
  const succeeded = results.filter((result) => result.success).length;
  const summary = {
    total: tasks.length,
    succeeded,
    success_rate: succeeded / tasks.length,
    min_success_rate: args.mock ? MOCK_MIN_SUCCESS : null,
    steps: results.reduce((sum, result) => sum + result.step_count, 0),
    tokens: results.reduce((sum, result) => sum + (result.tokens ?? 0), 0),
    approvals_requested: results.reduce((sum, result) => sum + result.approvals_requested, 0),
    by_task: summarizeRuns(results),
  };
  console.log(summaryLines(summary.by_task).join('\n'));
  meta.finished_at = new Date().toISOString();
  if (failure) meta.error = failure;
  const stamp = meta.started_at.replace(/[:.]/g, '-');
  fs.mkdirSync(args.out, { recursive: true });
  const out = path.join(args.out, `${meta.label}-${stamp}-${randomUUID()}.json`);
  const redact = (_, value) => apiKey && typeof value === 'string' ? value.replaceAll(apiKey, '<REDACTED>') : value;
  fs.writeFileSync(out, `${JSON.stringify({ meta, results, summary }, redact, 2)}\n`);
  console.log(`[agent-eval] traza guardada en ${out}`);
  if (failure) throw new Error(failure);
  if (summary.success_rate < (summary.min_success_rate ?? 1)) {
    const failed = results.filter((result) => !result.success);
    const reason = args.mock ? `umbral de ${MOCK_MIN_SUCCESS * 100}% incumplido: ` : '';
    throw new Error(`${reason}${succeeded}/${tasks.length} tareas exitosas (${failed.map((task) => task.id).join(', ')})`);
  }
}

if (require.main === module || (process.versions.electron && path.resolve(process.argv[1] || '') === __filename)) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`[agent-eval] ${error.message}`);
    process.exitCode = 1;
  }).finally(exitElectron);
}

async function run(args) {
  if (args[0] === '--electron') {
    launchElectron(__filename, args.slice(1));
    return;
  }
  await main();
}
module.exports = { TASKS, SCENARIOS, LEGACY_TASKS, parseArgs, finalAssistant, stepsOf, traceOf, usageOf, evaluateAssertions, ASSERTIONS, sendAndWait };
