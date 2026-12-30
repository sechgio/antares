'use strict';

const { observeStoredCommits, shared, ctx, bridge } = require('./agent-shared');

function decisions(doc) {
  const keys = [];
  for (const item of Object.values(doc?.items || {})) {
    if (item.status === 'needs_you') keys.push('work:' + item.id);
  }
  for (const task of Object.values(doc?.tasks || {})) {
    if (require('./agent-pending-inbox').pendingTask(task)) keys.push('task:' + task.id);
  }
  return keys;
}

function show() {
  const { Notification } = require('electron');
  if (!Notification.isSupported()) return;
  const note = new Notification({
    title: 'Pendiente de ti',
    body: 'Abre Antares para revisar una decisión del agente.',
  });
  note.on('click', () => {
    const win = require('./window-manager').getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  note.on('failed', () => console.warn('Windows no pudo mostrar el aviso de decisión pendiente.'));
  note.show();
}

async function observeDecisions(state, notify = show) {
  const docs = [state.TasksDoc, state.WorkDoc];
  const previous = new Map();
  const waiting = new Map();
  const shown = new Set();
  let timer;
  let closed = false;
  function offer(key, active) {
    if (closed || shown.has(key)) return;
    waiting.set(key, active);
    if (timer) return;
    timer = setTimeout(async () => {
      timer = null;
      const batch = [...waiting];
      waiting.clear();
      let ready = false;
      for (const [id, check] of batch) {
        try {
          if (!(await check())) continue;
          if (shown.size >= 500) shown.delete(shown.values().next().value);
          shown.add(id);
          ready = true;
        } catch {
          console.warn('No se pudo comprobar una decisión pendiente.');
        }
      }
      if (ready && !closed) {
        try {
          notify();
        } catch {
          console.warn('No se pudo enviar la notificación del agente.');
        }
      }
    }, 600);
    timer.unref?.();
  }
  for (const doc of docs) {
    previous.set(doc.definition.kind, new Set(decisions(await state.harness.snapshot(doc, ctx()))));
  }
  const stop = observeStoredCommits(state.harness, ({ changes }) => {
    for (const change of changes) {
      if (change.type === 'entry') {
        const entry = change.value;
        const result = entry.model?.[0] ?? entry.data;
        if (!result?.outcome) continue;
        const key = 'result:' + entry.conversationId;
        if (result.outcome === 'requiere_accion') offer(key, () => true);
        else {
          waiting.delete(key);
          shown.delete(key);
        }
        continue;
      }
      if (change.type !== 'document' || !previous.has(change.record.kind)) continue;
      const kind = change.record.kind;
      const before = previous.get(kind);
      const next = new Set(decisions(change.value));
      previous.set(kind, next);
      for (const key of before) if (!next.has(key)) shown.delete(key);
      for (const key of next) if (!before.has(key)) offer(key, () => previous.get(kind).has(key));
      if (next.size !== before.size || [...next].some((key) => !before.has(key)))
        require('./agent-projection').emitChanged({ inbox: true });
    }
  });
  return {
    approval(id) {
      offer('approval:' + id, () => shared.liveApprovals.has(id));
    },
    question(session, callId) {
      offer('question:' + session + ':' + callId, async () => {
        const { attention } = await bridge('agent_internal_activity', {});
        return attention?.[session] === 'waiting_input';
      });
    },
    dispose() {
      closed = true;
      clearTimeout(timer);
      stop();
    },
  };
}

module.exports = { observeDecisions, decisions };
