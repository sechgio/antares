'use strict';

const assert = require('node:assert/strict');
const runtime = require('../../electron/agent-runtime');
const { ctx } = require('../../electron/agent-shared');

module.exports = async function verifyControls({
  faux,
  fauxAssistantMessage,
  fauxToolCall,
  until,
  waitForAbort,
  future,
  dir,
  dbPath,
  openNodeSqliteStorage,
  bridge,
}) {
  const controls = (await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' })).session;
  const routine = (
    await runtime.handlers.agent_tasks_save({
      session_id: controls.id,
      content: 'Corrida que se puede detener',
      due_at: future,
      every_minutes: 60,
    })
  ).scheduled;
  const current = async () =>
    (await runtime.handlers.agent_tasks_list({ session_id: controls.id })).tasks.find((task) => task.id === routine.id);
  await runtime.handlers.agent_tasks_pause({ id: routine.id, paused: true });
  await runtime.shutdown();
  await runtime.open({ dir, storage: await openNodeSqliteStorage(dbPath), bridge, skipImport: true });
  assert.equal((await current()).paused, true);
  await assert.rejects(runtime.handlers.agent_tasks_run({ id: routine.id }), /Reanuda/);
  await runtime.handlers.agent_tasks_pause({ id: routine.id, paused: false });
  await runtime.handlers.agent_session_permissions_set({ id: controls.id, permission_mode: 'full' });

  let active = false;
  let nextMessage = false;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('task_schedule', { action: 'pause' })], { stopReason: 'toolUse' }),
    (_context, options) =>
      waitForAbort(options.signal, () => {
        active = true;
      }),
    (context) => {
      assert.match(JSON.stringify(context.messages), /Mensaje siguiente del chat/);
      nextMessage = true;
      return fauxAssistantMessage('El chat sigue activo');
    },
  ]);
  const restarted = await runtime.handlers.agent_tasks_run({ id: routine.id });
  assert.equal(structuredClone(restarted).scheduled.id, routine.id);
  await until(() => active);
  assert.equal((await runtime.handlers.agent_tasks_list({ session_id: controls.id })).queues[0]?.paused, true);
  const runId = (await current()).active_run_id;
  assert.ok(runId);
  const queuedRun = (
    await runtime.handlers.agent_tasks_save({
      session_id: controls.id,
      content: 'Corrida en espera',
      due_at: future,
    })
  ).scheduled;
  await runtime.handlers.agent_tasks_run({ id: queuedRun.id });
  const { harness } = runtime._internal.state();
  await until(async () =>
    (await harness.inspect(ctx())).submissions.some(
      (item) => item.status === 'queued' && item.requestId?.startsWith(`schedule:${queuedRun.id}:`),
    ),
  );
  const queued = (await runtime.handlers.agent_tasks_list({ session_id: controls.id })).tasks.find(
    (task) => task.id === queuedRun.id,
  );
  assert.deepEqual(await runtime.handlers.agent_tasks_stop({ id: queued.id, run_id: queued.active_run_id }), {
    stopped: true,
    effect: 'none',
  });
  assert.equal((await current()).status, 'delivering', 'retirar la corrida en espera conserva la activa');
  await runtime.handlers.agent_message_send({ session_id: controls.id, content: 'Mensaje siguiente del chat' });
  await runtime.handlers.agent_tasks_pause({ id: routine.id, paused: true });
  assert.equal((await current()).status, 'delivering');
  assert.deepEqual(await runtime.handlers.agent_tasks_stop({ id: routine.id, run_id: 'otra-corrida' }), {
    stopped: false,
  });
  for (let retry = 0; retry < 2; retry++)
    assert.deepEqual(await runtime.handlers.agent_tasks_stop({ id: routine.id, run_id: runId }), {
      stopped: true,
      effect: 'applied',
    });
  await until(() => nextMessage);
  const stopped = await current();
  assert.equal(stopped.status, 'pending');
  assert.equal(stopped.paused, true);
  assert.equal(stopped.runs.length, 1);
  assert.equal(stopped.runs[0].id, runId);
  assert.equal(stopped.runs[0].stopped, true);
  assert.ok(stopped.due_at > Date.now());
};
