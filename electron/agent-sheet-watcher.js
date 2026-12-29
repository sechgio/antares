'use strict';

const { createHash } = require('node:crypto');
const { shared, ctx, sessions, conversation } = require('./agent-shared');
const { matchesTrigger, sheetKeyIndex } = require('./agent-triggers');
const { connectionErrorResult } = require('./cloud-connector-common');
const sheets = require('./google-workspace-service');

const POLL_MS = 5 * 60_000;
let timer;
let controller;
let polling;

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function changes(values, keyIndex, cursor) {
  const rows = values.filter((row) => row.some((cell) => cell !== ''));
  const entries = rows.map((row) => [hash(row[keyIndex] ?? ''), hash(row)]);
  const remaining = new Map();
  const exact = new Map();
  for (const [key, fingerprint] of cursor?.entries || []) {
    remaining.set(key, (remaining.get(key) || 0) + 1);
    exact.set(fingerprint, (exact.get(fingerprint) || 0) + 1);
  }
  const unmatched = [];
  entries.forEach(([key, fingerprint], index) => {
    if (!exact.get(fingerprint)) unmatched.push(index);
    else {
      exact.set(fingerprint, exact.get(fingerprint) - 1);
      remaining.set(key, remaining.get(key) - 1);
    }
  });
  const changed = [];
  for (const index of unmatched) {
    const [key] = entries[index];
    if (remaining.get(key)) remaining.set(key, remaining.get(key) - 1);
    else if (cursor) changed.push(rows[index]);
  }
  return { entries, rows: changed };
}

async function canRead(session, trigger) {
  if (!session || session.deleted) return false;
  const toolRegistry = require('./agent-tool-registry');
  const toolGating = require('./agent-tool-gating');
  const allows = await toolRegistry.profileToolFilter(session);
  const { evaluateScoped, extractTargets } = require('./agent-policy-engine');
  const rule = evaluateScoped(
    toolGating.scopedRulesFor(session),
    extractTargets('gsheets_read', trigger),
  );
  const spec = { name: 'gsheets_read', module: 'connections', gated: false };
  const permission = require('./agent-tool-permissions').resolvePermission(spec, session, shared.globalRules);
  return (!allows || allows(spec.name)) && (!rule || rule.decision === 'allow') && permission.level === 'always_allow';
}

async function poll(state, task, signal, clock) {
  const trigger = task.trigger;
  const sessionId = task.target_session_id || task.session_id;
  const currentTask = (doc) => {
    const current = doc.tasks[task.id];
    return current?.status === 'pending' &&
      matchesTrigger(current.trigger, trigger) &&
      (current.target_session_id || current.session_id) === sessionId
      ? current
      : null;
  };
  const allowed = async () => {
    const byId = await sessions();
    return (
      (await canRead(byId[task.session_id], trigger)) &&
      (sessionId === task.session_id || (await canRead(byId[sessionId], trigger)))
    );
  };
  if (!(await allowed()) || signal.aborted) return;
  const now = clock();
  const pollAt = now + POLL_MS;
  const claimed = await state.harness.commit(async (tx) => {
    const doc = await tx.doc(state.TasksDoc);
    const current = currentTask(doc);
    if (!current || current.sheet_next_poll_at > now || doc.sheet_backoff?.until > now) return false;
    current.sheet_next_poll_at = pollAt;
    return true;
  }, ctx());
  if (!claimed || signal.aborted) return;
  let values;
  try {
    values = await sheets.readTriggerRange(trigger, signal);
  } catch (err) {
    if (signal.aborted) return;
    if (err?.status === 429) {
      await state.harness.commit(async (tx) => {
        const doc = await tx.doc(state.TasksDoc);
        const delay = Math.min((doc.sheet_backoff?.delay || POLL_MS) * 2, 60 * 60_000);
        doc.sheet_backoff = { delay, until: clock() + delay };
      }, ctx());
      return true;
    }
    const result = connectionErrorResult(err);
    if (
      result &&
      result !== task.sheet_connection_error &&
      currentTask(await state.harness.snapshot(state.TasksDoc, ctx()))
    ) {
      const conv = await conversation(sessionId);
      await require('./agent-projection').ensureWatcher((await sessions())[sessionId]);
      await conv.submit(
        {
          type: 'write',
          requestId: `sheet:${task.id}:auth:${task.sheet_cursor?.at || 0}:${err.code}`,
          entry: { kind: shared.NOTICE_KIND, data: { sheet_connection_error: result } },
        },
        ctx(),
      );
      await state.harness.commit(async (tx) => {
        const current = currentTask(await tx.doc(state.TasksDoc));
        if (current?.sheet_next_poll_at === pollAt) current.sheet_connection_error = result;
      }, ctx());
    }
    return;
  }
  if (signal.aborted || !(await allowed())) return;
  const { entries, rows } = changes(values, sheetKeyIndex(trigger.range, trigger.key_column), task.sheet_cursor);
  await require('./agent-tasks').fireEvent({
    ...trigger,
    at: now,
    task_id: task.id,
    session_id: sessionId,
    poll_at: pollAt,
    rowKey: hash([pollAt, rows]),
    cursor: { entries, at: now },
    rows,
  });
}

function syncWatchers(at) {
  const clock = at === undefined ? Date.now : () => at;
  const state = shared.state;
  const signal = controller?.signal;
  if (!state || !signal || signal.aborted || polling) return polling;
  polling = (async () => {
    const doc = await state.harness.snapshot(state.TasksDoc, ctx());
    if (doc?.sheet_backoff?.until > clock()) return;
    for (const task of Object.values(doc?.tasks || {})) {
      if (signal.aborted) break;
      if (
        task.status === 'pending' &&
        task.trigger?.type === 'sheet_row_added' &&
        !(task.sheet_next_poll_at > clock())
      ) {
        if (await poll(state, task, signal, clock)) break;
      }
    }
  })().finally(() => {
    polling = null;
  });
  return polling;
}

function start() {
  if (controller) return;
  controller = new AbortController();
  const sync = () => syncWatchers()?.catch(() => console.warn('[agent] falló el sondeo de Google Sheets'));
  timer = setInterval(sync, 30_000);
  timer.unref?.();
  sync();
}

async function stop() {
  clearInterval(timer);
  controller?.abort();
  await polling?.catch(() => console.warn('Falló la consulta de la hoja al detener el observador.'));
  controller = null;
}

module.exports = { syncWatchers, start, stop };
