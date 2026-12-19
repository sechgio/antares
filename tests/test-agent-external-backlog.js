'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

test('el watcher conserva y vacía una ráfaga tras reiniciar sin duplicar ni exceder la cuota', async (t) => {
  const mail = require('../electron/agent-mail-watcher');
  const connections = require('../electron/connections-session');
  const { shared } = require('../electron/agent-shared');
  const { commitExternalEvents } = require('../electron/agent-events-fire');
  let account = 'cuenta';
  let now = Date.parse('2026-12-01T08:00:00Z');
  t.mock.method(Date, 'now', () => now);
  t.mock.method(mail, 'mailContext', async () => {});
  t.mock.method(connections, 'loadTokens', () => ({ account }));
  const batch = Array.from({ length: 12 }, (_, i) => ({ id: `correo-${i}`, subject: `Asunto ${i}` }));
  let expired = false;
  const read = t.mock.method(mail, 'pollMail', async (_trigger, cursor, expectedAccount) => {
    assert.equal(expectedAccount, 'cuenta');
    if (expired)
      throw Object.assign(new Error('valor que nunca se muestra'), { code: 'external_trigger_cursor_expired' });
    if (cursor === '100') return { cursor: '102', items: batch };
    assert.equal(cursor, '102');
    return { cursor: '103', items: batch };
  });
  const watcher = require('../electron/agent-external-triggers');
  const trigger = { type: 'email_received', provider: 'google', query: 'pedido' };
  const key = (await watcher.prepareTrigger(trigger, true)).account;
  let disk = JSON.stringify({
    tasks: { a: { id: 'a', trigger, status: 'pending', content: 'Resume el pedido', session_id: 's1' } },
    trigger_state: { a: { account: key, cursor: '100' } },
  });
  const setup = () => {
    shared.state = {
      TasksDoc: 'tasks',
      harness: {
        snapshot: async () => JSON.parse(disk),
        commit: async (write) => {
          const doc = JSON.parse(disk);
          const output = await write({ doc: async () => doc });
          disk = JSON.stringify(doc);
          return output;
        },
      },
    };
  };
  const task = () => JSON.parse(disk).tasks.a;
  const state = () => JSON.parse(disk).trigger_state.a;
  const queued = () => Object.values(JSON.parse(disk).tasks).filter((item) => item.origin_task_id === 'a');

  shared.deps = { chord: {} };
  setup();
  t.after(() => {
    watcher.stop();
    shared.state = null;
    shared.deps = null;
  });
  const warn = t.mock.method(console, 'warn', () => {});
  shared.state.harness.snapshot = async () => undefined;
  watcher.start();
  await watcher.poll();
  assert.equal(warn.mock.callCount(), 0);
  shared.state.harness.snapshot = async () => { throw new Error('sin lectura'); };
  await watcher.poll();
  assert.equal(warn.mock.callCount(), 1);
  warn.mock.restore();
  setup();
  await watcher.poll();
  assert.equal(queued().length, 10);
  assert.equal(state().cursor, '102');
  assert.deepEqual(
    state().pending.map(({ id }) => id),
    ['correo-10', 'correo-11'],
  );
  assert.match(task().last_error, /2 eventos pendientes/);

  const wrongAccount = await commitExternalEvents('a', trigger, [], { cursor: '999', account: 'otra' });
  assert.equal(wrongAccount.fired, 0);
  assert.equal(state().cursor, '102');

  watcher.stop();
  setup();
  watcher.start();
  await watcher.poll();
  assert.equal(read.mock.callCount(), 1);
  assert.equal(queued().length, 10);

  now += 3_600_000;
  account = 'otra';
  await watcher.poll();
  assert.match(task().last_error, /cuenta.*no coincide/);
  assert.match(task().last_error, /2 eventos pendientes/);
  assert.equal(queued().length, 10);
  assert.equal(state().pending.length, 2);

  account = 'cuenta';
  await watcher.poll();
  assert.equal(queued().length, 12);
  assert.equal(state().pending, undefined);
  assert.equal(task().last_error, undefined);
  assert.equal(read.mock.callCount(), 1);
  for (const [index, item] of queued().entries()) {
    assert.ok(item.trigger_output.includes(`"id":"correo-${index}"`));
  }

  await watcher.poll();
  assert.equal(queued().length, 12);
  assert.equal(state().cursor, '103');
  assert.equal(state().activations.length, 2);

  expired = true;
  await watcher.poll();
  assert.match(task().last_error, /cursor de Gmail venció.*cobertura no está garantizada/);
  assert.doesNotMatch(task().last_error, /valor que nunca se muestra/);
  assert.equal(state().cursor, '103');
});

test('una respuesta repetida no duplica correos cuando la ráfaga supera la bandeja', async (t) => {
  const { shared } = require('../electron/agent-shared');
  const { commitExternalEvents } = require('../electron/agent-events-fire');
  const trigger = { type: 'email_received', provider: 'microsoft', query: 'pedido' };
  let time = Date.parse('2026-12-01T08:00:00Z');
  t.mock.method(Date, 'now', () => time);
  let disk = JSON.stringify({
    tasks: { a: { id: 'a', trigger, status: 'pending', session_id: 's1' } },
    trigger_state: { a: { account: 'cuenta' } },
  });
  const boot = () => {
    shared.state = {
      TasksDoc: 'tasks',
      harness: {
        commit: async (write) => {
          const doc = JSON.parse(disk);
          const result = await write({ doc: async () => doc });
          disk = JSON.stringify(doc);
          return result;
        },
      },
    };
  };
  shared.deps = { chord: {} };
  t.after(() => {
    shared.state = null;
    shared.deps = null;
  });
  boot();
  const items = Array.from({ length: 510 }, (_, i) => ({ id: `pedido-${i}` }));
  const commit = (events) => commitExternalEvents('a', trigger, events, { account: 'cuenta' });
  assert.equal((await commit(items)).fired, 10);
  for (let i = 0; i < 50; i++) {
    time += 3_600_000;
    assert.equal((await commit([])).fired, 10);
  }
  boot();
  time += 3_600_000;
  assert.equal((await commit(items)).fired, 0);
  assert.equal(Object.keys(JSON.parse(disk).tasks).length, 511);
});
