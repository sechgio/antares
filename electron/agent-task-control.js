'use strict';

const { randomUUID } = require('node:crypto');
const { shared, ctx, conversation, validation } = require('./agent-shared');
const { MAX_RUNS, deliveryNotice, isActiveTask, recordRun, transition } = require('./agent-task-utils');
const { isRecurring, nextOccurrence } = require('./agent-schedule');

const admitting = new Map();
const stopping = new Map();

function taskRequestId(task) {
  return task.current_request_id || (task.kind === 'queue' ? `queue:${task.id}` : `schedule:${task.id}:${task.due_at}`);
}

function activeRunId(task) {
  return task.active_run_id || taskRequestId(task);
}

function beginTaskRun(task, { claimToken, reason } = {}) {
  transition(task, 'delivering', reason);
  task.active_run_id = randomUUID();
  delete task.admitting_request_id;
  if (claimToken !== undefined) {
    task.claim_id = claimToken;
    task.claimed_at = Date.now();
  }
  return task.active_run_id;
}

function isCurrentTaskRun(current, task) {
  return ownsTaskRun(current, activeRunId(task));
}

function ownsTaskRun(task, runId) {
  return task?.status === 'delivering' && activeRunId(task) === runId && !isStopping(task);
}

function nextContinuationId(task) {
  return `${taskRequestId(task)}:cont${(Number(task.continuation_rounds) || 0) + 1}`;
}

async function reconcileTaskSubmission(tx, conversationId, task) {
  const pendingId = task.admitting_request_id;
  if (pendingId === nextContinuationId(task)) {
    const admitted = await tx.submissionByRequest(conversationId, pendingId);
    if (admitted) {
      task.active_run_id ||= activeRunId(task);
      task.current_request_id = pendingId;
      task.continuation_rounds = (Number(task.continuation_rounds) || 0) + 1;
      task.updated_at = Date.now();
      return admitted;
    }
  }
  return tx.submissionByRequest(conversationId, taskRequestId(task));
}

async function taskRunDelivery(state, session, task) {
  return state.harness.commit(async (tx) => {
    const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
    if (!isCurrentTaskRun(current, task)) return null;
    current.active_run_id ||= activeRunId(current);
    const submission = await reconcileTaskSubmission(tx, session.conversationId, current);
    return {
      submission,
      requestId: taskRequestId(current),
      rounds: Number(current.continuation_rounds) || 0,
      nextRequestId: nextContinuationId(current),
      runId: activeRunId(current),
    };
  }, ctx());
}

function hasDeletedProfile(session, profiles) {
  const profile = session?.profile;
  return profile && !profile.portable && !profiles[profile.id];
}

async function cancelOrphanedRoutines(state, tx) {
  const { tasks } = await tx.doc(state.TasksDoc);
  const { sessions } = await tx.doc(state.SessionsDoc);
  const { profiles } = await tx.doc(state.ProfilesDoc);
  for (const task of Object.values(tasks)) {
    if (!isActiveTask(task) && !['uncertain', 'blocked'].includes(task.status)) continue;
    const routine = task.kind === 'queue' ? tasks[task.origin_task_id] : task;
    if (!routine || (!routine.trigger && (task.kind === 'queue' || !isRecurring(routine)))) continue;
    if (
      !hasDeletedProfile(sessions[routine.session_id], profiles) &&
      !hasDeletedProfile(sessions[routine.target_session_id], profiles)
    )
      continue;
    transition(task, 'cancelled', 'El agente de esta conversación ya no existe');
  }
}

function summarizeTask({ sheet_rows, sheet_cursor, sheet_next_poll_at, sheet_connection_error, ...task }) {
  const summary = { ...task, runs: Array.isArray(task.runs) ? task.runs.slice(-MAX_RUNS) : [] };
  delete summary.trigger_output;
  delete summary.source_run;
  delete summary.admitting_request_id;
  if (task.status === 'delivering') summary.active_run_id = activeRunId(task);
  else delete summary.active_run_id;
  return summary;
}

function isStopping(task) {
  return stopping.get(task.id)?.runId === activeRunId(task);
}

function canClaimQueueTask(doc, task) {
  return (
    task?.status === 'pending' && !doc.queues?.[task.session_id]?.paused && !doc.tasks[task.origin_task_id]?.paused
  );
}

async function submitTaskInput(state, id, conv, draft, runId) {
  const admission = (async () => {
    const allowed = await state.harness.commit(async (tx) => {
      const current = (await tx.doc(state.TasksDoc)).tasks[id];
      if (!ownsTaskRun(current, runId)) return false;
      current.admitting_request_id = draft.requestId;
      return true;
    }, ctx());
    if (!allowed) return;
    try {
      return await conv.submit(draft, ctx());
    } catch (error) {
      const receipt = await conv.commit((tx) => tx.submissionByRequest(conv.id, draft.requestId), ctx());
      if (receipt?.type !== 'input') throw error;
      return state.harness.submission(receipt.id, ctx());
    }
  })();
  admitting.set(id, admission);
  try {
    return await admission;
  } finally {
    if (admitting.get(id) === admission) admitting.delete(id);
  }
}

async function setTaskPaused({ id, paused }) {
  const { harness, TasksDoc } = shared.state;
  return harness.commit(async (tx) => {
    const task = (await tx.doc(TasksDoc)).tasks[id];
    if (!task || task.kind === 'queue' || !isActiveTask(task))
      throw validation('El encargo ya no tiene corridas programadas');
    if (paused) task.paused = true;
    else delete task.paused;
    return { id, paused };
  }, ctx());
}

function stopTaskRun({ id, run_id: runId }) {
  const pending = stopping.get(id);
  if (pending?.runId === runId) return pending.result;
  if (pending) return { stopped: false };
  const result = stopRun(id, runId).finally(() => stopping.delete(id));
  stopping.set(id, { runId, result });
  return result;
}

async function stopRun(id, runId) {
  await admitting.get(id)?.catch(() => console.warn('La admisión de la tarea falló antes de poder detenerla.'));
  const { harness, TasksDoc, SessionsDoc } = shared.state;
  const result = await harness.commit(async (tx) => {
    const task = (await tx.doc(TasksDoc)).tasks[id];
    const receipt = task?.runs?.find((run) => run.id === runId && run.stopped);
    if (receipt) return { stopped: true, effect: receipt.effect };
    if (task?.status !== 'delivering' || activeRunId(task) !== runId) return { stopped: false };
    const session = (await tx.doc(SessionsDoc)).sessions[task.target_session_id || task.session_id];
    if (!session || session.deleted) return { stopped: false };
    const conversationId = session.conversationId;
    const submission = await reconcileTaskSubmission(tx, conversationId, task);
    if (submission?.status === 'done') return { stopped: false };
    const { effect, ownerId } = await stopSubmission(tx, conversationId, submission, task);
    const at = Date.now();
    const repeats = task.kind !== 'queue' && isRecurring(task);
    recordRun(task, {
      id: runId,
      at,
      due_at: task.due_at || task.created_at,
      status: 'uncertain',
      stopped: true,
      effect,
    });
    if (repeats) task.due_at = nextOccurrence(task, task.due_at, at);
    transition(task, repeats ? 'pending' : 'cancelled', 'Corrida detenida por el usuario');
    for (const key of [
      'claim_id',
      'claimed_at',
      'active_run_id',
      'admitting_request_id',
      'current_request_id',
      'continuation_rounds',
      'retry_at',
      'question',
      'last_error',
    ])
      delete task[key];
    return { stopped: true, effect, ownerId, sessionId: session.id };
  }, ctx());
  if (!result.stopped) return result;
  const { effect, ownerId, sessionId } = result;
  if (ownerId) {
    void harness
      .waitForTask(ownerId, ctx())
      .then(async () => {
        if (shared.deps.current) {
          const conv = await conversation(sessionId);
          await require('./agent-pi-queue').resumeAbortedQueue(conv, ownerId);
        }
        await deliveryNotice({ id: sessionId }, `stop:${runId}`, 'Corrida detenida por el usuario.');
      })
      .catch(() => console.warn('No se pudo notificar la detención del encargo.'));
  }
  return { stopped: true, effect };
}

async function stopSubmission(tx, conversationId, submission, task) {
  const { LiveDoc, InboxDoc } = shared.deps.pi;
  const earlierTurn = !!(task.continuation_rounds || task.reply_count);
  if (submission?.status === 'queued') {
    const inbox = await tx.doc(InboxDoc, conversationId);
    const index = inbox.items.findIndex((item) => item.id === submission.id);
    if (index >= 0) inbox.items.splice(index, 1);
    tx.settleSubmission(submission.id, { status: 'unanswered', reason: 'aborted' });
    return { effect: earlierTurn ? 'unknown' : 'none' };
  }
  if (submission?.status !== 'placed') return { effect: earlierTurn || submission?.entry ? 'unknown' : 'none' };
  const live = await tx.doc(LiveDoc, conversationId);
  if (live.run?.inputs[0] !== submission.id)
    throw validation('La corrida comparte el turno de otro mensaje y Antares no puede aislarla.');
  const owner = await tx.task(live.run.taskId);
  const tools = (
    await Promise.all((live.tools || []).filter(({ taskId }) => taskId).map(({ taskId }) => tx.task(taskId)))
  ).filter((tool) => tool && tool.state.status !== 'terminal');
  const effect = await appliedEffects(tx, conversationId, submission.entry, earlierTurn || tools.length > 0);
  for (const record of [owner, ...tools]) {
    if (record && record.state.status !== 'terminal') tx.setTask({ ...record, abortRequested: true });
  }
  return { effect, ownerId: owner?.id };
}

async function appliedEffects(tx, conversationId, entry, uncertain) {
  const { items, next } = await tx.scanEntries({ conversationId, minEntryId: entry }, 200);
  for (const item of items) {
    if (item.kind !== 'pi.tool-result') continue;
    const result = item.model?.[0];
    const spec = shared.toolSpecs.get(result?.toolName);
    if (!result?.isError && spec?.gated) return 'applied';
    if (!spec || spec.kind === 'meta' || spec.gated) uncertain = true;
  }
  return uncertain || next ? 'unknown' : 'none';
}

module.exports = {
  beginTaskRun,
  canClaimQueueTask,
  cancelOrphanedRoutines,
  hasDeletedProfile,
  isCurrentTaskRun,
  isStopping,
  ownsTaskRun,
  reconcileTaskSubmission,
  setTaskPaused,
  stopTaskRun,
  submitTaskInput,
  summarizeTask,
  taskRequestId,
  taskRunDelivery,
};
