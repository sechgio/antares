'use strict';

const approvalCopy = require('../shared/agent-approval-copy.json');
const { bridge, ctx, sessions } = require('./agent-shared');
const { mapWithConcurrency } = require('./autoimg-concurrency');
const { pendingUserApprovals } = require('./agent-tool-approval');
const { sanitizeProviderError } = require('./agent-provider-registry');

function pendingTask(task) {
  if (task.proactive_idea === 'pending') return false;
  if (task.status === 'to_verify') return !!task.runs?.at(-1)?.requires_action;
  return (
    ['blocked', 'needs_input', 'uncertain'].includes(task.status) ||
    (task.status === 'pending' && task.paused && !!task.last_error)
  );
}

function canResume(task) {
  if (!task.paused) return false;
  return task.status === 'pending' || (task.status === 'blocked' && require('./agent-schedule').isRecurring(task));
}

function taskEntry(task) {
  return {
    id: 'task-' + task.id,
    session_id: task.target_session_id || task.session_id,
    label: task.paused ? 'Rutina pausada' : task.question ? 'Pregunta de la rutina' : 'Revisar tarea',
    detail: task.last_error || task.content,
    task_id: task.id,
    ...(task.question && { question: task.question }),
    ...(canResume(task) && { can_resume: true }),
  };
}

const lastResults = new WeakMap();

async function latestResult(state, session) {
  if (!lastResults.has(state)) lastResults.set(state, new Map());
  const cache = lastResults.get(state);
  const id = session.conversationId;
  const prior = cache.get(id);
  const signature = JSON.stringify([session.incognito, session.incognito_periods]);
  if (prior?.signature === signature) return prior.result;
  const result = readResult(state, session);
  cache.set(id, { signature, result });
  try {
    return await result;
  } catch (error) {
    cache.delete(id);
    throw error;
  }
}

function invalidateResult(state, id) {
  lastResults.get(state)?.delete(id);
}

async function readResult(state, session) {
  const conv = await state.harness.conversation(session.conversationId, ctx());
  let cursor;
  do {
    const page = await conv.entries({}, 12, cursor, ctx());
    for (const entry of page.items) {
      const message = entry.model?.[0] ?? entry.data;
      if (!message?.outcome) continue;
      if (message.outcome !== 'requiere_accion') return;
      const at = message.timestamp ?? message.ts;
      const hidden = session.incognito || session.incognito_periods?.some(([a, b]) => at >= a && at <= (b ?? Infinity));
      const detail = hidden ? '' : sanitizeProviderError(message.summary || '').slice(0, 400);
      return {
        id: 'result-' + session.id + '-' + entry.id,
        session_id: session.id,
        label: 'Requiere acción',
        detail: detail || 'Revisa el último resultado en el chat.',
      };
    }
    cursor = page.next;
  } while (cursor);
}

async function sessionEntries(state, session, status) {
  const id = session.id;
  const items = [];
  if (status === 'waiting_approval' || status === 'waiting_input') {
    const approvals = await pendingUserApprovals(id);
    for (const approval of approvals)
      items.push({
        id: 'approval-' + approval.id,
        session_id: id,
        label: 'Aprobación',
        method: approval.method,
        detail:
          approval.method === 'mail_send'
            ? approvalCopy.mail_send
            : approval.method === 'slack_post'
              ? approvalCopy.slack_post
              : 'La acción sigue pendiente. Revisa la solicitud en el chat.',
      });
  }
  if (status === 'waiting_input') {
    const { questions } = await bridge('agent_internal_artifacts', { session_id: id });
    for (const question of questions || [])
      items.push({
        id: 'question-' + question.id,
        session_id: id,
        label: 'Pregunta',
        detail: session.incognito
          ? 'Abre el chat privado para responder.'
          : question.questions
              .map((part) => part.prompt)
              .join(' ')
              .slice(0, 500),
      });
  }
  const result = await latestResult(state, session);
  if (result) items.push(result);
  return items;
}

async function pendingInbox(state) {
  const [all, doc, { attention = {} }] = await Promise.all([
    sessions(),
    state.harness.snapshot(state.TasksDoc, ctx()),
    bridge('agent_internal_activity', {}),
  ]);
  const active = Object.values(all).filter((item) => !item.deleted);
  const items = [];
  let incomplete = false;
  await mapWithConcurrency(active, 4, async (session) => {
    try {
      items.push(...(await sessionEntries(state, session, attention[session.id])));
    } catch {
      incomplete = true;
    }
  });
  const records = Object.values(doc?.tasks || {});
  const tasks = records.filter(pendingTask).map(taskEntry);
  const reported = new Set(
    records.flatMap((task) =>
      (task.runs ?? [])
        .filter((run) => run.requires_action && run.message_id)
        .map((run) => 'result-' + (task.target_session_id || task.session_id) + '-' + run.message_id),
    ),
  );
  const visible = new Set(active.map((session) => session.id));
  const pending = [...items, ...tasks].filter((entry) => visible.has(entry.session_id) && !reported.has(entry.id));
  pending.sort((a, b) => a.session_id.localeCompare(b.session_id) || a.id.localeCompare(b.id));
  const briefs = (doc?.proactive?.inbox || []).filter(
    (entry) => entry.kind === 'brief' && visible.has(entry.session_id),
  );
  return { pending, incomplete, briefs };
}

module.exports = { pendingInbox, pendingTask, invalidateResult };
