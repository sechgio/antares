'use strict';

const crypto = require('node:crypto');
const { shared, ctx } = require('./agent-shared');

// Disparo idempotente de encargos encadenados: la escritura en la bandeja de
// triggers y la creación del encargo en cola ocurren en el mismo commit, así
// un reinicio a mitad no duplica ni pierde la activación.
async function fireEvent(event) {
  const state = shared.state;
  if (!state) return { fired: 0 };
  const { matchesTrigger, inboxEntry, inboxAccept } = require('./agent-triggers');
  const snapshot = await state.harness.snapshot(state.TasksDoc, ctx());
  const sheet = event.type === 'sheet_row_added';
  const candidates = sheet
    ? [snapshot?.tasks?.[event.task_id]].filter(Boolean)
    : Object.values(snapshot.tasks || {}).filter(
        (task) => task.trigger && task.status === 'pending' && matchesTrigger(task.trigger, event),
      );
  if (!candidates.length) return { fired: 0 };
  return state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    if (!Array.isArray(doc.trigger_inbox)) doc.trigger_inbox = [];
    doc.next_queue_seq = Number(doc.next_queue_seq) || 1;
    doc.queues = doc.queues || {};
    let fired = 0;
    const now = Date.now();
    for (const task of candidates) {
      const current = doc.tasks[task.id];
      if (!current || current.status !== 'pending' || !current.trigger) continue;
      if (sheet) {
        if (
          !matchesTrigger(current.trigger, event) ||
          current.sheet_next_poll_at !== event.poll_at ||
          (current.target_session_id || current.session_id) !== event.session_id
        )
          continue;
        current.sheet_cursor = event.cursor;
        delete current.sheet_connection_error;
        delete doc.sheet_backoff;
        if (!event.rows.length) continue;
      }
      const outcome = inboxAccept(doc.trigger_inbox, inboxEntry(current.trigger, event, current.id));
      doc.trigger_inbox = outcome.items;
      if (!outcome.accepted) continue;
      const spawnId = current.target_session_id || current.session_id;
      if (!doc.queues[spawnId]) doc.queues[spawnId] = { paused: false, updated_at: now };
      const queued = {
        id: crypto.randomUUID(),
        session_id: spawnId,
        kind: 'queue',
        seq: doc.next_queue_seq++,
        content: current.content,
        due_at: 0,
        interval_ms: 0,
        status: 'pending',
        created_at: now,
        updated_at: now,
        origin_task_id: current.id,
        runs: [],
        ...(sheet ? { sheet_rows: event.rows } : {}),
      };
      doc.tasks[queued.id] = queued;
      fired += 1;
    }
    return { fired };
  }, ctx());
}

async function fireTaskCompleted(sourceTaskId) {
  const state = shared.state;
  if (!state) return { fired: 0 };
  const snapshot = await state.harness.snapshot(state.TasksDoc, ctx());
  const source = (snapshot.tasks || {})[sourceTaskId];
  if (!source) return { fired: 0 };
  return fireEvent({
    type: 'task_completed',
    task_id: sourceTaskId,
    cycle: (source.runs || []).length,
    at: Date.now(),
  });
}

module.exports = {
  fireEvent,
  fireTaskCompleted,
};
