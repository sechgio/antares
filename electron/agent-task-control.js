'use strict';

const { randomUUID } = require('node:crypto');
const { shared, ctx, conversation, validation } = require('./agent-shared');
const { MAX_RUNS, deliveryNotice, isActiveTask, recordRun, transition } = require('./agent-task-utils');
const { isRecurring, nextOccurrence } = require('./agent-schedule');

const admitting = new Map();
const stopping = new Map();
const turnStops = new Map();

function stoppingTurn(id) {
  return turnStops.has(id);
}

function trackStop(sessionId, completion) {
  for (const request of turnStops.values()) {
    if (request.sessionId === sessionId) request.dispatches.push(completion);
  }
}

async function confirmStop(stop) {
  const failures = (await Promise.all(stop.dispatches)).filter(Boolean);
  if (failures.length) throw new Error('El turno se detuvo pero no pude confirmar el cierre de todas sus operaciones.', { cause: failures[0] });
}

async function stopAtBoundary(id, signal) {
  const request = turnStops.get(id);
  if (!request) return;
  request.boundary.resolve();
  if (!signal || signal.aborted) return;
  const stopped = Promise.withResolvers();
  signal.addEventListener('abort', stopped.resolve, { once: true });
  try {
    await Promise.race([stopped.promise, request.finished.promise]);
  } finally {
    signal.removeEventListener('abort', stopped.resolve);
  }
}

function stopTurn(session, mode = 'hard', cancel) {
  if (!['graceful', 'hard'].includes(mode)) throw validation('Modo de cancelación desconocido');
  const id = session.conversationId;
  const previous = turnStops.get(id);
  if (previous) {
    if (mode === 'hard') {
      previous.mode = mode;
      previous.boundary.resolve();
    }
    return previous.result;
  }
  const stop = { sessionId: session.id, mode, boundary: Promise.withResolvers(), finished: Promise.withResolvers(), dispatches: [] };
  turnStops.set(id, stop);
  stop.result = cancel(session, stop).finally(() => {
    turnStops.delete(id);
    stop.finished.resolve();
  });
  return stop.result;
}

async function waitForStep(stop, live, pending, conv) {
  if (stop.mode !== 'graceful' || pending.length) return;
  const active = live.tools?.some(slot => slot.status === 'running' && !['ask_user', 'wait_event'].includes(slot.name));
  if (active) await Promise.race([stop.boundary.promise, conv.waitForIdle(ctx())]);
}

function stoppedSummary(turn, mode) {
  const steps = turn?.currentPlan?.steps.filter(step => step.status === 'done' && step.evidence) ?? [];
  const done = steps.map(step => shared.neutralizePlanText(step.title)).join(', ').slice(0, 360);
  const count = [...(turn?.toolCallIds?.values() ?? [])].filter(Boolean).length;
  const completed = count ? `${count} paso${count === 1 ? '' : 's'} con resultado comprobado.` : 'Sin pasos comprobados.';
  const summary = done ? 'Completado: ' + done + '.' : completed;
  return mode === 'hard' ? summary + ' Comprueba las acciones interrumpidas antes de repetirlas.' : summary;
}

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
  delete summary.event_failures;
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

function resumeRoutine(task) {
  if (task.status === 'blocked' && task.paused && isRecurring(task)) {
    task.due_at = nextOccurrence(task, task.due_at, Date.now());
    transition(task, 'pending', 'Reanudado por el usuario');
    delete task.retry_at;
  }
  delete task.paused;
  delete task.event_failures;
  if (task.trigger || task.status === 'pending') delete task.last_error;
}

async function setTaskPaused({ id, paused }) {
  const { harness, TasksDoc } = shared.state;
  return harness.commit(async (tx) => {
    const task = (await tx.doc(TasksDoc)).tasks[id];
    const halted = !paused && task?.paused && task.status === 'blocked' && isRecurring(task);
    if (!task || task.kind === 'queue' || (!halted && !isActiveTask(task)))
      throw validation('El encargo ya no tiene corridas programadas');
    if (paused) task.paused = true;
    else resumeRoutine(task);
    return { id, paused, watch: task.trigger?.type === 'file_changed' };
  }, ctx()).then(async ({ watch, ...result }) => {
    if (watch) await require('./agent-file-watcher').syncWatchers();
    return result;
  });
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
  trackStop,
  confirmStop,
  stopTurn,
  stoppingTurn,
  waitForStep,
  stopAtBoundary,
  stoppedSummary,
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
