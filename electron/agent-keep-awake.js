'use strict';

const { appendLogEvent } = require('./app-log');
const { observeStoredCommits } = require('./agent-shared');

const LOOKAHEAD_MS = 15 * 60_000;

function decide({ settings, tasks, sessions }, now) {
  if (settings?.keep_awake === false) return false;
  if (
    Object.values(sessions?.sessions || {}).some(
      ({ deleted, delegation }) =>
        !deleted &&
        delegation &&
        delegation.delivery?.state !== 'unreachable' &&
        (delegation.status === 'pending' || delegation.status === 'working'),
    )
  )
    return true;

  return Object.values(tasks?.tasks || {}).some((task) => {
    if (task.status === 'delivering') return true;
    if (task.status !== 'pending') return false;
    if (task.kind === 'queue') return !tasks.queues?.[task.session_id]?.paused;
    return !task.trigger && Number.isFinite(task.due_at) && task.due_at > 0 && task.due_at < now + LOOKAHEAD_MS;
  });
}

function observeKeepAwake({ harness, TasksDoc, SessionsDoc, SettingsDoc }, blocker, context) {
  const documents = [
    ['tasks', TasksDoc],
    ['sessions', SessionsDoc],
    ['settings', SettingsDoc],
  ];
  const keys = new Map(documents.map(([key, doc]) => [doc.definition.kind, key]));
  const state = {};
  let blockerId = null;
  let initialized = false;
  let closed = false;

  function setBlocked(blocked) {
    if (blocked === (blockerId !== null)) return;
    const event = blocked ? 'agent.keep_awake.start' : 'agent.keep_awake.stop';
    try {
      if (blocked) {
        blockerId = blocker.start('prevent-app-suspension');
      } else {
        blocker.stop(blockerId);
        blockerId = null;
      }
      appendLogEvent('INFO', event, { outcome: 'success' });
    } catch {
      appendLogEvent('WARN', event, { outcome: 'failed' });
    }
  }

  function refresh() {
    if (initialized && !closed) setBlocked(decide(state, Date.now()));
  }

  const unsubscribe = observeStoredCommits(harness, ({ changes }) => {
    let changed = false;
    for (const change of changes) {
      if (change.type !== 'document') continue;
      const key = keys.get(change.record.kind);
      if (!key) continue;
      state[key] = change.value;
      changed = true;
    }
    if (changed) refresh();
  });

  const ready = Promise.all(
    documents.map(async ([key, doc]) => {
      const value = await harness.snapshot(doc, context);
      if (!Object.hasOwn(state, key)) state[key] = value;
    }),
  ).then(() => {
    initialized = true;
    refresh();
  });

  return {
    ready,
    refresh,
    dispose() {
      closed = true;
      unsubscribe();
      setBlocked(false);
    },
  };
}

module.exports = { decide, observeKeepAwake };
