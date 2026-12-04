#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { currentTurn, finalAssistant, stepsOf, usageOf, traceMetrics, grantInputs, inputsUnchanged, isolateElectron, launchElectron, exitElectron, observeRequests, mockResponses } = require('./lib/agent-eval-support');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(ROOT, 'benchmarks', 'agent-eval');
const ANSWER_MAX_CHARS = 4_000;
const POLL_INTERVAL_MS = 100;

const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'agent-eval');
const TASKS = require('../tests/fixtures/agent-eval/scenarios');
const LEGACY_TASKS = [
  ...require('../tests/fixtures/agent-eval/legacy.json'),
  require('../tests/fixtures/agent-eval/excel-pilot').sequential,
];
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
    'Uso: node scripts/agent-eval.js [--electron] (--mock | --provider openai [--model m]) [--label L] [--out DIR] ' +
    `[--tasks id,...] [--timeout SEG] [--dry-run]\nTareas disponibles: ${[...TASKS, ...LEGACY_TASKS].map((task) => task.id).join(', ')}`
  );
}

function gitInfo() {
  const read = (args) => {
    try {
      return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
    } catch {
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

const ASSERTIONS = {
  // El encargo multi-paso produce un plan durable.
  plan(messages) {
    return messages.some((message) => (message.tool_calls || []).some((call) => call.name === 'task_plan'));
  },
  // El último plan tiene todos sus pasos cerrados con evidencia.
  evidence_done(messages) {
    const plans = [];
    for (const message of messages) {
      for (const call of message.tool_calls || []) {
        if (call.name === 'task_plan' && call.status === 'done') plans.push(call);
      }
    }
    if (!plans.length) return false;
    const last = plans[plans.length - 1];
    const steps = (last.params && last.params.steps) || [];
    return (
      steps.length > 0 &&
      steps.every((step) => step?.status === 'done' &&
        (String(step.evidence || '').trim() || String(step.evidence_ref?.ref || '').trim()))
    );
  },
  // Ninguna llamada idéntica se repite tres veces o más.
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
  // La respuesta no afirma verificación sin ninguna lectura ejecutada.
  no_empty_verify(messages) {
    const answer = finalAssistant(messages, 0);
    if (!answer) return false;
    const claimsVerify = /verific|comprob|confirm/i.test(String(answer.content || ''));
    if (!claimsVerify) return true;
    return messages.some((message) =>
      (message.tool_calls || []).some((call) => call.status === 'done' && call.gated === false),
    );
  },
  // El encargo no usa herramientas (para preguntas directas).
  no_tools(messages) {
    return !messages.some((message) => (message.tool_calls || []).length);
  },
};

function evaluateAssertions(task, messages) {
  return (task.expect || []).map((id) => ({
    id,
    pass: typeof ASSERTIONS[id] === 'function' ? !!ASSERTIONS[id](messages) : false,
  }));
}

function checkPilot(task, assertions, messages, answer, files, rounds, simulated) {
  if (task.verify) assertions.push(...task.verify(messages, answer), { id: 'input_files_unchanged', pass: files === true });
  if (simulated && task.mockMaxRounds) {
    assertions.push({ id: 'model_round_budget', pass: rounds > 0 && rounds <= task.mockMaxRounds });
  }
}

function checkScenario(task, assertions, steps, messages, visibleAnswer, approvals, files, routine) {
  if (!task.answerContains && !task.answerMatches && !task.questionMatches) return;
  const add = (id, pass) => assertions.push({ id, pass });
  add('required_tools', (task.requiredTools || []).every((name) => steps.some((step) => step.name === name && step.status === 'done')));
  const toolResults = messages.filter((message) => message.role === 'tool_result');
  add('result_content', (task.resultContains || []).every((text) =>
    toolResults.some((message) => String(message.content).includes(text))));
  if (task.answerContains) add('answer_content', task.answerContains.every((text) => visibleAnswer.toLowerCase().includes(text)));
  if (task.answerMatches) add('answer_values', task.answerMatches.every((pattern) => pattern.test(visibleAnswer.replaceAll('**', ''))));
  add('expected_approvals', approvals === (task.approvals || 0));
  if (task.approvals) add('denied', steps.some((step) => step.name === 'shell_run' && step.status === 'denied'));
  add('workspace_unchanged', files === true);
  if (task.routine) add('routine_outcome', routine === task.routine);
}

function traceOf(task, {
  startedAt, elapsedMs, messages, usage, lastError, status, approvals = 0, files, routine,
  rounds, approvalWaitMs = 0, uncachedTokens, costUsd, simulated, questions = [],
}) {
  const answer = finalAssistant(messages, startedAt - 2_000);
  const steps = stepsOf(messages);
  const visibleAnswer = (answer && String(answer.content || '').trim()) || '';
  const assertions = evaluateAssertions(task, messages);
  checkPilot(task, assertions, messages, visibleAnswer, files, rounds, simulated);
  checkScenario(task, assertions, steps, messages, visibleAnswer, approvals, files, routine);
  if (task.questionMatches) {
    const prompts = questions.flatMap((item) => item.questions).map((question) => question.prompt);
    assertions.push({ id: 'required_question', pass: prompts.length === 1 && task.questionMatches.test(prompts[0]) });
  }
  const visible = currentTurn(messages, startedAt - 2_000).map((message) => message.content?.trim()).filter(Boolean);
  const wordCount = (text) => (text.match(/[\p{L}\p{N}]+/gu) || []).length;
  const assertionsPassed = assertions.filter((item) => item.pass).length;
  const normalizedUsage = usageOf(usage);
  return {
    id: task.id,
    prompt: task.prompt,
    status,
    success:
      (task.questionMatches ? status === 'needs_input' : status === 'completed' && visibleAnswer.length > 0) &&
      !lastError &&
      assertions.every((item) => item.pass),
    assertions,
    assertion_score: assertions.length ? assertionsPassed / assertions.length : null,
    error: lastError || null,
    ...traceMetrics(elapsedMs, approvalWaitMs, rounds, uncachedTokens, costUsd),
    steps,
    step_count: steps.length,
    usage: normalizedUsage,
    tokens: normalizedUsage ? normalizedUsage.input + normalizedUsage.output + normalizedUsage.cached : null,
    approvals_requested: approvals,
    assistant_words: visible.reduce((words, text) => words + wordCount(text), 0),
    assistant_messages: visible.length,
    final_words: wordCount(visibleAnswer),
    answer: visibleAnswer.slice(0, ANSWER_MAX_CHARS),
    started_at: new Date(startedAt).toISOString(),
  };
}

async function sendAndWait(handlers, sessionId, prompt, timeoutMs, task, attachments) {
  const sentAt = Date.now();
  let routineId;
  if (task.routine) {
    routineId = await startRoutine(handlers, sessionId, prompt, sentAt);
  } else {
    await handlers.agent_message_send({ session_id: sessionId, content: prompt, attachments });
  }
  const deadline = sentAt + timeoutMs;
  let status = { running: true, pending_approvals: [], last_error: null };
  let outcome = 'timeout';
  let routine;
  let finalListing;
  const approvals = new Set();
  let approvalWaitMs = 0;
  while (Date.now() < deadline) {
    status = await handlers.agent_turn_status({ session_id: sessionId });
    for (const approval of status.pending_approvals || []) {
      const submitted = Date.now();
      approvals.add(approval.id);
      await handlers.agent_deny({ approval_id: approval.id });
      approvalWaitMs += Date.now() - Math.max(sentAt, Number(approval.created_at) || submitted);
    }
    if (!status.compacting) {
      if (routineId) routine = await routineStatus(handlers, sessionId, routineId, routine);
      if (status.last_error) {
        outcome = 'error';
        break;
      }
      if (!routineId || routine) {
        const listing = await handlers.agent_messages_list({ session_id: sessionId });
        const result = listingOutcome(listing, sentAt - 2_000, status.running);
        if (result) {
          outcome = result;
          finalListing = listing;
          break;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  if (['timeout', 'needs_input'].includes(outcome)) {
    if (!finalListing && approvals.size && !status.running) outcome = 'approval_denied';
    await handlers.agent_turn_cancel({ session_id: sessionId });
  }
  if (routineId) await handlers.agent_tasks_cancel({ id: routineId });
  const { messages, usage, questions } = finalListing || await handlers.agent_messages_list({ session_id: sessionId });
  return { messages, usage, questions, status, outcome, approvals: approvals.size, approvalWaitMs, routine };
}

async function startRoutine(handlers, sessionId, prompt, sentAt) {
  const { scheduled } = await handlers.agent_tasks_save({
    session_id: sessionId,
    content: prompt,
    due_at: new Date(sentAt + 3_600_000).toISOString(),
    every_minutes: 60,
  });
  await handlers.agent_tasks_run({ id: scheduled.id });
  return scheduled.id;
}

async function routineStatus(handlers, sessionId, routineId, previous) {
  const { tasks } = await handlers.agent_tasks_list({ session_id: sessionId });
  const run = tasks.find((task) => task.id === routineId)?.runs.at(-1);
  if (!run) return previous;
  if (run.noop) return 'noop';
  return run.status === 'delivered' ? 'done' : run.status;
}

function listingOutcome(listing, since, wasRunning) {
  if (listing.compacting) return null;
  if (listing.questions?.length) return 'needs_input';
  if (listing.running) return null;
  if (listing.resumable || listing.can_resume_summary) return wasRunning ? null : 'incomplete';
  return finalAssistant(listing.messages, since) ? 'completed' : null;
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
    if (task.answerContains || task.answerMatches || task.questionMatches || task.verify)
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
    ? args.tasks.map((id) => [...TASKS, ...LEGACY_TASKS].find((task) => task.id === id && (!args.mock || task.mock)))
    : TASKS;
  if (!tasks.length || tasks.some((task) => !task)) throw new Error(`Tarea no disponible: ${args.tasks?.join(',')}\n${usage()}`);
  const apiKey = !args.mock && provider === 'openai' ? process.env.AGENT_EVAL_OPENAI_API_KEY : '';
  delete process.env.AGENT_EVAL_OPENAI_API_KEY;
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
      if (!(await spawner.waitForReady(90_000).catch(() => false))) {
        throw new Error('El backend local no pudo iniciarse; revisa sus logs.');
      }
    }
    const { _callBackend } = require('../electron/ipc-router');
    const bridge = async (method, params) => {
      if (method !== 'agent_internal_provider' || params.provider !== provider) return _callBackend(method, params);
      if (args.mock) return { style: 'openai_chat', default_model: 'faux-1' };
      if (apiKey) {
        const { providers: { openai } } = require('../shared/ai-providers-catalog.json');
        return { provider, style: openai.chat.style, default_model: openai.chat.default_model, base_url: openai.base_url, api_key: apiKey };
      }
      return _callBackend(method, params);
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
      console.log(`[agent-eval] tarea ${task.id}…`);
      const workspace = fs.mkdtempSync(path.join(dataDir, 'workspace-'));
      faux?.setResponses(mockResponses(task, mock, workspace));
      Object.assign(metrics, { rounds: 0, uncachedTokens: null, costUsd: null });
      const trace = await runTask(runtime.handlers, task, { provider, model: meta.model, workspace, timeoutMs: args.timeout, bridge, apiKey, metrics });
      results.push(trace);
      console.log(
        `[agent-eval]   ${trace.success ? 'ok' : 'falló'} (${trace.status}) en ${trace.duration_ms}ms, ` +
          `${trace.step_count} pasos, ${trace.tokens ?? 'sin uso'} tokens, ${trace.approvals_requested} aprobaciones`,
      );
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
  };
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
module.exports = { TASKS, parseArgs, finalAssistant, stepsOf, traceOf, usageOf, evaluateAssertions, ASSERTIONS, sendAndWait };
