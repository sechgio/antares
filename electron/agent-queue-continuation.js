'use strict';

const { ctx } = require('./agent-shared');
const { MAX_TASK_CONTINUATIONS, transition, submitContinuation } = require('./agent-task-utils');
const { beginTaskRun, canClaimQueueTask, isCurrentTaskRun, isStopping, ownsTaskRun } = require('./agent-task-control');

function pauseQueue(doc, sessionId, reason) {
  const current = doc.queues?.[sessionId];
  if (current?.paused) return;
  doc.queues ||= {};
  doc.queues[sessionId] = { ...current, paused: true, paused_reason: reason, updated_at: Date.now() };
}

async function pauseQueueFor(state, sessionId, reason) {
  await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    pauseQueue(doc, sessionId, reason);
  }, ctx());
}

async function holdQueueTask(state, task, reason) {
  await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const current = doc.tasks[task.id];
    if (!isCurrentTaskRun(current, task)) return;
    const stalled = reason === 'stalled_read';
    transition(current, 'pending', stalled ? 'Lectura repetida sin avance' : 'Continuación automática agotada');
    current.continuation_rounds = Math.max(1, Number(current.continuation_rounds) || 0);
    delete current.claim_id;
    delete current.claimed_at;
    delete current.retry_at;
    delete current.current_request_id;
    current.last_error = stalled
      ? 'La misma lectura seguía fallando. Reanuda la cola cuando puedas probar otra vía.'
      : 'El turno alcanzó el tope de continuaciones automáticas. Reanuda la cola para seguir.';
    current.updated_at = Date.now();
    pauseQueue(doc, current.session_id, 'continuation');
  }, ctx());
}

async function resumeHeldQueueTask(state, session, task, claimToken) {
  const requestId = `queue:${task.id}:held:${Date.now()}`;
  const runId = await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const current = doc.tasks[task.id];
    if (!canClaimQueueTask(doc, current)) return false;
    const running = Object.values(doc.tasks).some(
      (other) => other.kind === 'queue' && other.session_id === task.session_id && other.status === 'delivering',
    );
    if (running) return false;
    current.current_request_id = requestId;
    current.continuation_rounds = 0;
    delete current.retry_at;
    return beginTaskRun(current, { claimToken });
  }, ctx());
  if (!runId) return;
  try {
    await require('./agent-provider-registry').ensureProvider(session.provider, session.model);
    await require('./agent-projection').ensureWatcher(session);
    await submitHeldContinuation(state, session, task, requestId, runId);
  } catch (err) {
    const message = require('./agent-provider-registry')
      .sanitizeProviderError(String(err?.message || err))
      .slice(0, 300);
    await state.harness.commit(async (tx) => {
      const doc = await tx.doc(state.TasksDoc);
      const current = doc.tasks[task.id];
      if (!ownsTaskRun(current, runId)) return;
      transition(current, 'pending');
      current.continuation_rounds = MAX_TASK_CONTINUATIONS;
      current.last_error = message;
      delete current.claim_id;
      delete current.claimed_at;
      delete current.current_request_id;
      pauseQueue(doc, task.session_id, 'continuation');
    }, ctx());
  }
}

async function submitHeldContinuation(state, session, task, requestId, runId) {
  const placed = await submitContinuation(state, session, task, requestId, runId);
  if (!placed && !isStopping({ id: task.id, active_run_id: runId }))
    throw new Error('No se pudo reanudar el encargo de la cola');
}

module.exports = { pauseQueueFor, holdQueueTask, resumeHeldQueueTask };
