'use strict';

const crypto = require('node:crypto');
const { shared, ctx } = require('./agent-shared');

// Disparo idempotente de encargos encadenados: la escritura en la bandeja de
// triggers y la creación del encargo en cola ocurren en el mismo commit, así
// un reinicio a mitad no duplica ni pierde la activación.
async function fireEvent(event) {
  const state = shared.state;
  if (!state) return { fired: 0 };
  const { matchesTrigger, inboxEntry, inboxAccept, TASK_TYPES } = require('./agent-triggers');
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
      if (!current || current.paused || current.status !== 'pending' || !matchesTrigger(current.trigger, event)) continue;
      if (sheet) {
        if (
          current.sheet_next_poll_at !== event.poll_at ||
          (current.target_session_id || current.session_id) !== event.session_id
        )
          continue;
        current.sheet_cursor = event.cursor;
        delete current.sheet_connection_error;
        delete doc.sheet_backoff;
        if (!event.rows.length) continue;
      }
      if (event.run_id && TASK_TYPES.has(event.type)) {
        if (enqueueTaskEvent(doc, current, event, now)) fired += 1;
        continue;
      }
      if (event.version) {
        if (!acceptFileVersion(doc, current.id, event)) continue;
      } else {
        const outcome = inboxAccept(doc.trigger_inbox, inboxEntry(current.trigger, event, current.id));
        doc.trigger_inbox = outcome.items;
        if (!outcome.accepted) continue;
      }
      enqueueTrigger(doc, current, now, undefined, sheet ? event.rows : undefined, event.path);
      fired += 1;
    }
    return { fired };
  }, ctx());
}

// Registro durable de la versión procesada de cada archivo por rutina. Antes
// del inventario inicial no hay registro y el evento vivo se acepta tal cual.
function acceptFileVersion(doc, taskId, event) {
  const seen = doc.file_versions?.[taskId];
  if (!seen) return true;
  const key = require('./agent-triggers').normalizePath(event.path);
  if (seen[key] === event.version) return false;
  seen[key] = event.version;
  return true;
}

function enqueueTrigger(doc, task, now, trigger_output, sheet_rows, filePath) {
  const sessionId = task.target_session_id || task.session_id;
  doc.queues ||= {};
  doc.queues[sessionId] ||= { paused: false, updated_at: now };
  doc.next_queue_seq = Number(doc.next_queue_seq) || 1;
  const id = crypto.randomUUID();
  doc.tasks[id] = {
    id,
    session_id: sessionId,
    kind: 'queue',
    seq: doc.next_queue_seq++,
    content: task.content,
    due_at: 0,
    interval_ms: 0,
    status: 'pending',
    created_at: now,
    updated_at: now,
    origin_task_id: task.id,
    runs: [],
    ...(trigger_output === undefined ? {} : { trigger_output }),
    ...triggerFile(task, filePath),
    ...(sheet_rows ? { sheet_rows } : {}),
  };
}

function triggerFile(task, filePath) {
  return task.field_report ? { field_report: { ...task.field_report, path: filePath } } : {};
}

async function commitExternalEvents(id, event, items, checkpoint) {
  const state = shared.state;
  if (!state) return { fired: 0 };
  const { matchesTrigger, inboxEntry, inboxAccept } = require('./agent-triggers');
  return state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const task = doc.tasks[id];
    if (task?.status !== 'pending' || task.paused || !matchesTrigger(task.trigger, event)) return { fired: 0 };
    doc.trigger_state ||= {};
    const previous = doc.trigger_state[id];
    if (checkpoint && previous?.account !== checkpoint.account) return { fired: 0 };
    const now = Date.now();
    const activations = (previous?.activations || []).filter((item) => now - item.at < 3600000);
    let fired = 0;
    let limited = false;
    let duplicate = false;
    for (const item of items) {
      const entry = inboxEntry(task.trigger, { id: item.id, at: now }, id);
      if (activations.some((accepted) => accepted.key === entry.key)) {
        duplicate = true;
        continue;
      }
      const result = inboxAccept(doc.external_trigger_inbox, entry, activations);
      doc.external_trigger_inbox = result.items;
      if (!result.accepted) {
        limited ||= result.limited === true;
        duplicate ||= !result.limited;
        continue;
      }
      activations.push({ key: entry.key, at: now });
      enqueueTrigger(
        doc,
        task,
        now,
        require('./agent-execution').toolOutputBlock(`trigger:${event.type}`, item.payload),
      );
      fired += 1;
    }
    doc.trigger_state[id] = { ...previous, ...checkpoint, activations };
    return { fired, limited, duplicate };
  }, ctx());
}

function pendTaskEvent(doc, task, run, type) {
  const { matchesTrigger, dedupeKey } = require('./agent-triggers');
  const event = {
    type,
    task_id: task.id,
    run_id: run.id,
    ...(task.origin_task_id ? { origin_task_id: task.origin_task_id } : {}),
  };
  const destinations = Object.values(doc.tasks)
    .filter((target) => target.status === 'pending' && !target.paused && matchesTrigger(target.trigger, event))
    .map((target) => target.id);
  if (!destinations.length) return;
  doc.pending_task_events ||= {};
  doc.pending_task_events[dedupeKey({ type }, event)] = { ...event, destinations };
}

function enqueueTaskEvent(doc, target, event, now) {
  const { dedupeKey } = require('./agent-triggers');
  const key = dedupeKey(target.trigger, event);
  doc.task_event_receipts ||= {};
  doc.task_event_receipts[target.id] ||= {};
  const receipts = doc.task_event_receipts[target.id];
  if (Object.hasOwn(receipts, key)) return false;
  enqueueTrigger(doc, target, now);
  receipts[key] = true;
  return true;
}

async function drainTaskEvents() {
  const state = shared.state;
  if (!state) return;
  const snapshot = await state.harness.snapshot(state.TasksDoc, ctx());
  if (!snapshot.pending_task_events) return;
  const { matchesTrigger } = require('./agent-triggers');
  await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    for (const event of Object.values(doc.pending_task_events || {})) {
      for (const id of event.destinations) {
        const target = doc.tasks[id];
        if (target?.status === 'pending' && matchesTrigger(target.trigger, event))
          enqueueTaskEvent(doc, target, event, Date.now());
      }
    }
    delete doc.pending_task_events;
  }, ctx());
}

module.exports = {
  fireEvent,
  commitExternalEvents,
  pendTaskEvent,
  drainTaskEvents,
};
