'use strict';

const { randomUUID } = require('node:crypto');
const { ctx } = require('./agent-shared');
const { MAX_TASK_CONTINUATIONS, transition, submitContinuation } = require('./agent-task-utils');
const { canClaimQueueTask, isStopping } = require('./agent-task-control');

async function pauseQueueFor(state, sessionId, reason) {
  await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const current = doc.queues?.[sessionId];
    if (current?.paused) return;
    doc.queues = doc.queues || {};
    doc.queues[sessionId] = { ...(current || {}), paused: true, paused_reason: reason, updated_at: Date.now() };
  }, ctx());
}

async function holdQueueTask(state, task) {
  await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const current = doc.tasks[task.id];
    if (!current || current.status !== 'delivering') return;
    transition(current, 'pending', 'Continuación automática agotada');
    delete current.claim_id;
    delete current.claimed_at;
    delete current.retry_at;
    delete current.current_request_id;
    current.last_error = 'El turno alcanzó el tope de continuaciones automáticas. Reanuda la cola para seguir.';
    current.updated_at = Date.now();
    const queue = doc.queues?.[current.session_id];
    if (!queue?.paused) {
      doc.queues = doc.queues || {};
      doc.queues[current.session_id] = {
        ...(queue || {}),
        paused: true,
        paused_reason: 'continuation',
        updated_at: Date.now(),
      };
    }
  }, ctx());
}

async function resumeHeldQueueTask(state, session, task, claimToken) {
  const requestId = `queue:${task.id}:held:${Date.now()}`;
  const runId = randomUUID();
  const claimed = await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const current = doc.tasks[task.id];
    if (!canClaimQueueTask(doc, current)) return false;
    const running = Object.values(doc.tasks).some(
      (other) => other.kind === 'queue' && other.session_id === task.session_id && other.status === 'delivering',
    );
    if (running) return false;
    transition(current, 'delivering');
    current.active_run_id = runId;
    delete current.admitting_request_id;
    current.claim_id = claimToken;
    current.claimed_at = Date.now();
    current.current_request_id = requestId;
    current.continuation_rounds = 0;
    delete current.retry_at;
    return true;
  }, ctx());
  if (!claimed) return;
  try {
    await require('./agent-provider-registry').ensureProvider(session.provider, session.model);
    await require('./agent-projection').ensureWatcher(session);
    await submitHeldContinuation(state, session, task, requestId, runId);
  } catch (err) {
    const message = require('./agent-provider-registry')
      .sanitizeProviderError(String(err?.message || err))
      .slice(0, 300);
    await state.harness.commit(async (tx) => {
      const current = (await tx.doc(state.TasksDoc)).tasks[task.id];
      if (!current || current.status !== 'delivering' || current.claim_id !== claimToken) return;
      transition(current, 'pending');
      current.continuation_rounds = MAX_TASK_CONTINUATIONS;
      current.last_error = message;
      delete current.claim_id;
      delete current.claimed_at;
      delete current.current_request_id;
    }, ctx());
    await pauseQueueFor(state, task.session_id, 'continuation');
  }
}

async function submitHeldContinuation(state, session, task, requestId, runId) {
  const placed = await submitContinuation(state, session, task, requestId);
  if (!placed && !isStopping({ id: task.id, active_run_id: runId }))
    throw new Error('No se pudo reanudar el encargo de la cola');
}

module.exports = { pauseQueueFor, holdQueueTask, resumeHeldQueueTask };
