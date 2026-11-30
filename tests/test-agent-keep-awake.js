'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir, stubModule, evictModule } = require('./helpers/harness');

const logs = [];
const logPath = stubModule('electron/app-log.js', {
  ...require('../electron/app-log'),
  appendLogEvent: (...args) => logs.push(args),
});
const { decide } = require('../electron/agent-keep-awake');
const runtime = require('../electron/agent-runtime');
const { ctx } = require('../electron/agent-shared');

const MINUTE = 60_000;

function testDecision() {
  const now = 1_000_000;
  const task = { status: 'pending', due_at: now + 15 * MINUTE };
  const state = { tasks: { tasks: { t: task }, queues: {} }, sessions: { sessions: {} } };
  assert.equal(decide({}, now), false);
  assert.equal(decide(state, now), false, 'el límite de 15 minutos es estricto');
  assert.equal(decide(state, now + 1), true, 'el reloj puede activar el bloqueo sin un commit');
  task.due_at = now - MINUTE;
  assert.equal(decide(state, now), true, 'un encargo vencido sigue pendiente');
  task.trigger = { type: 'task_completed' };
  assert.equal(decide(state, now), false, 'un disparador por evento espera en reposo');
  delete task.trigger;
  for (const status of ['delivered', 'cancelled', 'needs_input', 'blocked', 'to_verify', 'uncertain']) {
    task.status = status;
    assert.equal(decide(state, now), false, status);
  }

  Object.assign(task, { kind: 'queue', session_id: 's', status: 'pending', due_at: 0 });
  assert.equal(decide(state, now), true);
  state.tasks.queues.s = { paused: true };
  assert.equal(decide(state, now), false);
  task.status = 'delivering';
  assert.equal(decide(state, now), true, 'pausar la cola deja terminar la entrega activa');
  task.status = 'delivered';
  const child = { delegation: { status: 'pending' } };
  state.sessions.sessions.child = child;
  assert.equal(decide(state, now), true);
  child.delegation.status = 'working';
  assert.equal(decide(state, now), true);
  state.settings = { keep_awake: false };
  assert.equal(decide(state, now), false);
  state.settings.keep_awake = true;
  child.delegation.delivery = { state: 'unreachable' };
  assert.equal(decide(state, now), false, 'una delegación sin reintentos pendientes libera el bloqueo');
  child.delegation.delivery = { state: 'pending' };
  child.deleted = true;
  assert.equal(decide(state, now), false);
}

async function testRuntime() {
  const calls = [];
  const dir = makeTempDir('antares-keep-awake-');
  const options = {
    dir,
    dbPath: path.join(dir, 'agent.sqlite'),
    skipImport: true,
    bridge: async (method) => {
      assert.equal(method, 'agent_internal_tools');
      return { tools: [] };
    },
    powerSaveBlocker: {
      start: (mode) => {
        calls.push(mode);
        return 0;
      },
      stop: (id) => calls.push(id),
    },
  };
  const get = runtime.handlers.agent_settings_get;
  const set = (keep_awake) => runtime.handlers.agent_settings_set({ keep_awake });
  try {
    const { harness, TasksDoc, SessionsDoc } = await runtime.open(options);
    assert.deepEqual(await get(), { keep_awake: true });
    assert.deepEqual(calls, []);

    const saveRoutine = (task) =>
      harness.commit(async (tx) => {
        (await tx.doc(TasksDoc)).tasks.routine = task;
      }, ctx());
    const routine = { status: 'pending', interval_ms: 30 * MINUTE, due_at: Date.now() + 10 * MINUTE };
    const mode = 'prevent-app-suspension';
    await saveRoutine(routine);
    assert.deepEqual(calls, [mode], 'un commit con rutina a diez minutos activa el bloqueo');
    await saveRoutine({ ...routine, status: 'delivering' });
    assert.deepEqual(calls, [mode], 'la entrega conserva el mismo bloqueo');
    await saveRoutine({ ...routine, due_at: routine.due_at + routine.interval_ms });
    assert.deepEqual(calls, [mode, 0], 'la siguiente ocurrencia lejana deja dormir al equipo');

    await harness.commit(async (tx) => {
      const { id: conversationId } = await tx.createConversation({ ownership: { kind: 'ownerless' } });
      (await tx.doc(SessionsDoc)).sessions.child = { conversationId, delegation: { status: 'working' } };
    }, ctx());
    assert.deepEqual(calls, [mode, 0, mode]);
    assert.deepEqual(await set(false), { keep_awake: false });
    assert.deepEqual(calls, [mode, 0, mode, 0]);
    await runtime.shutdown();

    const reopened = await runtime.open(options);
    assert.deepEqual(await get(), { keep_awake: false });
    assert.deepEqual(calls, [mode, 0, mode, 0], 'el ajuste desactivado se conserva al reabrir');
    await set(true);
    assert.deepEqual(calls, [mode, 0, mode, 0, mode]);
    await reopened.harness.commit(async (tx) => {
      (await tx.doc(SessionsDoc)).sessions.child.delegation.status = 'delivered';
      Object.assign((await tx.doc(TasksDoc)).tasks, {
        queued: { kind: 'queue', session_id: 's', status: 'pending' },
      });
    }, ctx());
    assert.deepEqual(calls, [mode, 0, mode, 0, mode], 'un mismo commit sustituye el trabajo sin soltar el bloqueo');
    await runtime.shutdown();
    assert.deepEqual(calls, [mode, 0, mode, 0, mode, 0]);
    assert.deepEqual(
      logs,
      ['start', 'stop', 'start', 'stop', 'start', 'stop'].map((operation) => [
        'INFO',
        `agent.keep_awake.${operation}`,
        { outcome: 'success' },
      ]),
    );
  } finally {
    await runtime.shutdown();
    evictModule(logPath);
  }
}

testDecision();
testRuntime()
  .then(() => {
    console.log('[PASS] Regla de suspensión, commits, persistencia, logs y liberación al salir.');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
