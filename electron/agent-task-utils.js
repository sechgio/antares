'use strict';

const { randomUUID } = require('node:crypto');

const MAX_RUNS = 10;
const MAX_EVENTS = 50;
const MAX_QUESTION_CHARS = 500;
const MAX_OUTPUT_CHARS = 4000;
const MAX_MESSAGE_CHARS = 4000;
const MAX_STOP_REASON_CHARS = 400;
const MAX_TASK_CONTINUATIONS = 3;
const CONTINUATION_SUFFIX = /:cont\d+$/;

const NEEDS_INPUT = /NECESITA ENTRADA:\s*([\s\S]+)$/i;
const BLOCKED_MARKER = /BLOQUEADO:\s*([\s\S]+)$/i;
const TASK_REPORT_TOOL = {
  name: 'task_report',
  module: 'plan',
  kind: 'meta',
  gated: false,
  replay_safe: true,
  description:
    'Antes de responder al cerrar un encargo, registra done, needs_input (pregunta al usuario), blocked (motivo) ' +
    'o noop (encargo de vigilancia sin novedad que merezca atención).',
  inputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string', enum: ['done', 'needs_input', 'blocked', 'noop'] },
      detail: { type: 'string', description: 'Pregunta exacta o motivo concreto si no puedes terminar' },
    },
    required: ['status'],
  },
};
const TASK_REPORT_PROMPT =
  'Antes de responder, usa task_report: done si terminaste, needs_input con la pregunta exacta, blocked con el motivo, ' +
  'o noop si el encargo era de vigilancia o repaso y no hay nada nuevo que merezca la atención del usuario. ' +
  'No inventes novedades, cifras ni urgencia: lo que no puedas comprobar con las herramientas, decláralo sin verificar. ' +
  'Si la herramienta no está disponible, termina con «NECESITA ENTRADA:» o «BLOQUEADO:» cuando corresponda.';

function isActiveTask(task) {
  return ['pending', 'delivering', 'needs_input'].includes(task.status);
}

function pruneTasks(doc) {
  const tasks = Object.values(doc.tasks);
  for (const old of tasks.filter((task) => !isActiveTask(task)).slice(0, Math.max(0, tasks.length - 199))) {
    delete doc.tasks[old.id];
    delete doc.task_event_receipts?.[old.id];
    delete doc.trigger_state?.[old.id];
  }
}

function transition(task, to, reason) {
  if (task.status === to) {
    task.updated_at = Date.now();
    return;
  }
  task.events = Array.isArray(task.events) ? task.events.slice(-(MAX_EVENTS - 1)) : [];
  task.events.push({
    at: Date.now(),
    from: String(task.status || ''),
    to,
    ...(reason ? { reason: String(reason).slice(0, MAX_STOP_REASON_CHARS) } : {}),
  });
  task.status = to;
  task.updated_at = Date.now();
}

function closeRunIdentity(task, id) {
  const active = task.active_run_id;
  delete task.active_run_id;
  delete task.admitting_request_id;
  return id || active || randomUUID();
}

function recordRun(task, entry) {
  const run = { ...entry, id: closeRunIdentity(task, entry.id), ...(task.late_due_at === entry.due_at ? { late: true } : {}) };
  task.runs = Array.isArray(task.runs) ? task.runs.slice(-(MAX_RUNS - 1)) : [];
  task.runs.push(run);
  task.last_run_at = entry.at;
  task.last_status = entry.status;
  task.updated_at = entry.at;
  if (entry.error) task.last_error = entry.error;
  else if (entry.status === 'delivered') delete task.last_error;
  return run;
}

function deliveryEvidence(outcome) {
  const { evidence } = outcome;
  if (!evidence || (outcome.kind === 'noop' && !evidence.outputs.length)) return {};
  return { evidence: { status: evidence.status, outputs: evidence.outputs } };
}

function recordDelivery(doc, task, { at, due_at, outcome }) {
  const noop = outcome.kind === 'noop';
  const run = recordRun(task, {
    at, due_at, status: 'delivered', silent: !!task.silent,
    ...(noop ? { noop: true } : outcome.output ? { output: outcome.output } : {}),
    ...(outcome.message_id && { message_id: outcome.message_id, start_id: outcome.start_id }),
    ...(outcome.requiresAction && { requires_action: true }),
    ...deliveryEvidence(outcome),
  });
  if (!noop && outcome.output) task.output = outcome.output;
  if (task.procedure_trial || outcome.requiresAction) return run;
  const { pendTaskEvent } = require('./agent-events-fire');
  if (task.kind !== 'queue') pendTaskEvent(doc, task, run, 'task_completed');
  if (!noop) pendTaskEvent(doc, task, run, 'task_result_new');
  return run;
}

async function deliveryNotice(session, requestId, text) {
  const { conversation, ctx, shared } = require('./agent-shared');
  try {
    await (await conversation(session.id)).submit({
      type: 'write', requestId: `${requestId}:notice`,
      entry: { kind: shared.NOTICE_KIND, data: { text } },
    }, ctx());
  } catch (err) {
    console.warn('[agent] no se pudo mostrar el aviso del encargo:', err?.name);
  }
}

function quoted(text, max) {
  const line = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/[«»]/g, '"')
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function unmarked(text) {
  const shared = require('./agent-shared').shared;
  return String(text || '')
    .replaceAll(shared.CONTEXT_MARKER, '(Contexto de Antares)')
    .replaceAll(shared.CHECK_MARKER, '(Comprobación de Antares)');
}

function lastAnswerText(entries) {
  const answer = entries.findLast(
    (entry) =>
      entry.kind === 'pi.assistant' &&
      entry.model?.[0] &&
      !entry.model[0].content.some((block) => block.type === 'toolCall'),
  )?.model[0];
  return unmarked(
    require('./agent-provider-registry').sanitizeProviderError(
      (answer?.content || [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n'),
    ),
  ).trim();
}

function normalizeTaskReport(args) {
  const kind = args?.status;
  if (kind === 'done' || kind === 'noop') return { kind };
  const detail = typeof args?.detail === 'string' ? unmarked(args.detail).trim() : '';
  if (kind === 'needs_input' && detail) return { kind, question: detail.slice(0, MAX_QUESTION_CHARS) };
  if (kind === 'blocked' && detail) return { kind, reason: detail.slice(0, MAX_STOP_REASON_CHARS) };
  throw new Error('Usa task_report con status=done o noop, o indica status=needs_input o blocked y el campo detail.');
}

function consecutiveFailures(runs) {
  let count = 0;
  for (const run of [...(Array.isArray(runs) ? runs : [])].reverse()) {
    if (run.status !== 'uncertain' && run.status !== 'failed') break;
    count += 1;
  }
  return count;
}

function taskOutcome(text, entries, manualReview) {
  const final = entries.at(-1)?.model?.[0];
  return reconcileOutcome(reportedOutcome(text, entries), final, manualReview);
}

function reconcileOutcome(outcome, final, manualReview) {
  if (manualReview && final?.outcome === 'requiere_accion' && outcome.kind === 'done')
    return { ...outcome, requiresAction: true };
  if (final?.outcome && final.outcome !== 'exito' && ['done', 'noop'].includes(outcome.kind))
    return { ...outcome, kind: 'blocked', reason: final.summary };
  return outcome;
}

function reportedOutcome(text, entries) {
  const result = entries.findLast((entry) => {
    const message = entry.model?.[0];
    return entry.kind === 'pi.tool-result' && message?.toolName === TASK_REPORT_TOOL.name && !message.isError;
  });
  if (result) {
    const report = JSON.parse(result.model[0].content.find((block) => block.type === 'text').text);
    return { ...report, reported: true, output: text.slice(0, MAX_OUTPUT_CHARS) };
  }
  const input = NEEDS_INPUT.exec(text);
  if (input) {
    return {
      kind: 'needs_input',
      reported: true,
      question: input[1].trim().slice(0, MAX_QUESTION_CHARS),
      output: text.slice(0, input.index).trim().slice(0, MAX_OUTPUT_CHARS),
    };
  }
  const blocked = BLOCKED_MARKER.exec(text);
  if (blocked) {
    return {
      kind: 'blocked',
      reported: true,
      reason: blocked[1].trim().slice(0, MAX_STOP_REASON_CHARS),
      output: text.slice(0, blocked.index).trim().slice(0, MAX_OUTPUT_CHARS),
    };
  }
  return { kind: 'done', reported: false, output: String(text || '').trim().slice(0, MAX_OUTPUT_CHARS) };
}

function noopAcceptance(outcome) {
  return outcome.evidence?.incomplete || outcome.evidence?.changed ? 'evidence_conflict' : 'complete';
}

function deliveryAcceptance(outcome, { recurring = false, openSteps = false } = {}) {
  if (outcome?.kind === 'needs_input' || outcome?.kind === 'blocked') return outcome.kind;
  if (openSteps) return 'open';
  if (outcome?.kind === 'noop') return noopAcceptance(outcome);
  if (outcome?.kind !== 'done') return 'uncertain';
  if (recurring && !outcome.reported) return 'unreported';
  return 'complete';
}

function deliveryEvidenceIssue(acceptance) {
  return acceptance === 'evidence_conflict'
    ? 'No se puede cerrar como sin novedad: hay cambios o comprobaciones pendientes.'
    : '';
}

function deliveryEvidenceWarning(outcome) {
  return outcome.requiresAction || outcome.evidence?.incomplete ? 'Quedó pendiente comprobar el resultado exacto.' : undefined;
}

function queueBudgetHold(aborted, continuation, rounds) {
  if (!aborted || !continuation) return false;
  if (['token_budget', 'usd_budget'].includes(continuation.reason)) return false;
  return continuation.reason === 'stalled_read' || (Number(rounds) || 0) >= MAX_TASK_CONTINUATIONS;
}

function canContinueTask(aborted, continuation, rounds) {
  return aborted && !!continuation &&
    !['token_budget', 'usd_budget', 'stalled_read'].includes(continuation.reason) &&
    rounds < MAX_TASK_CONTINUATIONS;
}

function startsUserTurn(entry) {
  if (entry.kind !== 'pi.user') return false;
  const content = entry.model?.[0]?.content;
  const first = typeof content === 'string' ? content : content?.[0]?.text;
  return !first?.startsWith(require('./agent-shared').shared.CHECK_MARKER);
}

function latestTaskTurn(entries) {
  return entries.slice(entries.findLastIndex(startsUserTurn) + 1);
}

function latestTaskOutcome(entries, manualReview) {
  const turn = latestTaskTurn(entries);
  return taskOutcome(lastAnswerText(turn), turn, manualReview);
}

async function submissionOutcome(session, submission, manualReview) {
  const { conversation } = require('./agent-shared');
  const conv = await conversation(session.id);
  const entries = await require('./agent-projection').allEntries(conv);
  const start = entries.findIndex((entry) => entry.id === submission.entry);
  const end = entries.findIndex((entry) => entry.id === submission.answer);
  if (start < 0 || end <= start) return { kind: 'blocked', reason: 'No se pudo recuperar la respuesta de este encargo.' };
  return submissionResult(conv, submission.requestId, entries, start, end, manualReview);
}

async function earlierSubmissionStarts(conv, requestId) {
  if (!CONTINUATION_SUFFIX.test(requestId)) return new Set();
  return conv.commit(async (tx) => {
    const starts = new Set();
    let parent = requestId;
    while (CONTINUATION_SUFFIX.test(parent)) {
      parent = parent.replace(CONTINUATION_SUFFIX, '');
      const previous = await tx.submissionByRequest(conv.id, parent);
      if (!previous || previous.entry !== undefined) starts.add(previous?.entry);
    }
    return starts;
  }, require('./agent-shared').ctx());
}

async function submissionResult(conv, requestId, entries, start, end, manualReview) {
  const { shared } = require('./agent-shared');
  const turn = entries.slice(start + 1, end + 1);
  const report = lastAnswerText(turn);
  const outcome = taskOutcome(report, turn, manualReview);
  if (outcome.kind !== 'done' && outcome.kind !== 'noop') return outcome;
  const starts = await earlierSubmissionStarts(conv, requestId);
  let collecting = false;
  const earlier = starts.size ? entries.slice(0, start).filter((entry) => {
    if (starts.delete(entry.id)) {
      collecting = true;
      return false;
    }
    if (startsUserTurn(entry)) collecting = false;
    return collecting;
  }) : [];
  const evidence = require('./agent-task-evidence').taskRunEvidence(earlier.length ? [...earlier, ...turn] : turn, shared.toolSpecs);
  return { ...outcome, report, message_id: entries[end].id, start_id: entries[start].id, evidence: starts.size ? { ...evidence, status: 'unverified', incomplete: true } : evidence };
}

async function submitContinuation(state, session, task, requestId, runId) {
  const { shared, conversation, continuationContext } = require('./agent-shared');
  try {
    const conv = await conversation(session.id);
    const checkpoint = (await continuationContext(session)) ||
      'El turno anterior se interrumpió antes de completar el encargo.';
    const placed = await require('./agent-task-control').submitTaskInput(state, task.id, conv,
      {
        type: 'input',
        content:
          shared.CONTEXT_MARKER + '\n' +
          'Continuación automática del encargo retenido: reanuda el trabajo donde quedó. ' +
          checkpoint + '\n' + TASK_REPORT_PROMPT,
        requestId,
        whenBusy: 'followUp',
      },
      runId,
    );
    return !!placed;
  } catch (err) {
    console.warn('[agent] continuación automática falló:', require('./agent-provider-registry').sanitizeProviderError(String((err && err.message) || err)));
    return false;
  }
}

function resolveTimezone(value) {
  const { validation } = require('./agent-shared');
  if (value === undefined || value === null || value === '')
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  if (typeof value !== 'string' || value.length > 64) throw validation('Zona horaria no válida');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
  } catch {
    throw validation('Zona horaria no válida');
  }
  return value;
}

function scheduledResult(task) {
  return { scheduled: JSON.parse(JSON.stringify(task)) };
}

module.exports = {
  scheduledResult,
  resolveTimezone,
  MAX_RUNS,
  MAX_EVENTS,
  MAX_QUESTION_CHARS,
  MAX_OUTPUT_CHARS,
  MAX_MESSAGE_CHARS,
  MAX_STOP_REASON_CHARS,
  MAX_TASK_CONTINUATIONS,
  TASK_REPORT_TOOL,
  TASK_REPORT_PROMPT,
  isActiveTask,
  pruneTasks,
  recordRun,
  recordDelivery,
  deliveryNotice,
  transition,
  quoted,
  unmarked,
  normalizeTaskReport,
  consecutiveFailures,
  latestTaskOutcome,
  latestTaskAnswer: (entries) => lastAnswerText(latestTaskTurn(entries)),
  submissionOutcome,
  deliveryAcceptance,
  deliveryEvidenceIssue,
  deliveryEvidenceWarning,
  queueBudgetHold,
  canContinueTask,
  submitContinuation,
};
