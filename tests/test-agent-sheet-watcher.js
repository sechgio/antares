'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { shared } = require('../electron/agent-shared');
const watcher = require('../electron/agent-sheet-watcher');
const sheets = require('../electron/google-workspace-service');

test('sondea como máximo cada cinco minutos, espera tras 429 y detecta cambios en la clave', async (t) => {
  const trigger = { type: 'sheet_row_added', spreadsheet_id: 'sheet_123', range: 'Hoja1!B2:D', key_column: 'C' };
  const task = { id: 'task', session_id: 'bot', status: 'pending', trigger, content: 'Procesa filas' };
  const doc = { tasks: { task } };
  const session = { id: 'bot', conversationId: 'conv' };
  shared.deps = { chord: { BACKGROUND_CONTEXT: {} } };
  shared.state = {
    TasksDoc: 'tasks',
    SessionsDoc: 'sessions',
    harness: {
      snapshot: async (kind) => structuredClone(kind === 'tasks' ? doc : { sessions: { bot: session } }),
      commit: async (apply) => apply({ doc: async () => doc }),
    },
  };
  let values = [
    ['dato', 'SGIO-1'],
    ['otro', 'SGIO-2'],
  ];
  let limit = false;
  const read = t.mock.method(sheets, 'readTriggerRange', async () => {
    if (limit) throw Object.assign(new Error('rate limit'), { status: 429 });
    return values;
  });
  t.after(async () => {
    await watcher.stop();
    shared.state = null;
    shared.deps = null;
  });
  session.tool_rules = [{ scope: 'tool', target: 'gsheets_read', level: 'blocked' }];
  watcher.start();
  await watcher.syncWatchers();
  assert.equal(read.mock.callCount(), 0);
  delete session.tool_rules;
  await watcher.syncWatchers();
  const now = task.sheet_cursor.at;
  const minute = 60_000;
  const activations = () => Object.values(doc.tasks).filter((item) => item.origin_task_id === task.id);
  assert.equal(activations().length, 0);
  await watcher.syncWatchers(now + 5 * minute - 1);
  assert.equal(read.mock.callCount(), 1);
  limit = true;
  await watcher.syncWatchers(now + 5 * minute);
  assert.equal(read.mock.callCount(), 2);
  await watcher.syncWatchers(now + 14 * minute);
  assert.equal(read.mock.callCount(), 2);
  await watcher.syncWatchers(now + 15 * minute);
  assert.equal(read.mock.callCount(), 3);
  limit = false;
  values = [
    ['otro editado', 'SGIO-2'],
    ['dato', 'SGIO-3'],
    ['nuevo', 'SGIO-4'],
  ];
  await watcher.syncWatchers(now + 34 * minute);
  assert.equal(read.mock.callCount(), 3);
  await watcher.syncWatchers(now + 35 * minute);
  assert.equal(read.mock.callCount(), 4);
  assert.deepEqual(
    activations().map((item) => item.sheet_rows),
    [[values[1], values[2]]],
  );
  assert.equal(doc.sheet_backoff, undefined);
  const duplicate = ['distinto', 'SGIO-2'];
  values = [duplicate, ...values];
  await watcher.syncWatchers(now + 40 * minute);
  assert.deepEqual(activations().at(-1).sheet_rows, [duplicate]);
  task.status = 'cancelled';
  await watcher.syncWatchers(now + 45 * minute);
  assert.equal(read.mock.callCount(), 5);
});
