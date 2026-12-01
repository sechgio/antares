'use strict';

const assert = require('node:assert/strict');
const runtime = require('../../electron/agent-runtime');
const scheduler = require('../../electron/agent-tasks');
const { ctx } = require('../../electron/agent-shared');

module.exports = async function verifyContinuationLimit({
  faux,
  fauxAssistantMessage,
  until,
  waitForAbort,
  session,
  future,
  list,
}) {
  const stateForContinuation = runtime._internal.state();
  const capTask = await runtime.handlers.agent_tasks_save({
    session_id: session.id,
    content: 'Encargo que agota sus continuaciones',
    due_at: future,
  });
  let capHanging = false;
  faux.setResponses([
    (_, { signal }) =>
      waitForAbort(signal, () => {
        capHanging = true;
      }),
  ]);
  await runtime.handlers.agent_tasks_run({ id: capTask.scheduled.id });
  await until(() => capHanging);
  await stateForContinuation.harness.commit(async (tx) => {
    const sdoc = await tx.doc(stateForContinuation.SessionsDoc);
    sdoc.sessions[session.id].continuation = {
      reason: 'tool_budget',
      rounds: 40,
      pending_steps: [],
      created_at: Date.now(),
    };
    const tdoc = await tx.doc(stateForContinuation.TasksDoc);
    tdoc.tasks[capTask.scheduled.id].continuation_rounds = 3;
  }, ctx());
  await runtime.handlers.agent_turn_cancel({ session_id: session.id });
  await until(async () => (await list()).find((task) => task.id === capTask.scheduled.id)?.status === 'uncertain');
  const capDone = (await list()).find((task) => task.id === capTask.scheduled.id);
  assert.match(
    capDone.last_error,
    /se detuvo antes de completar/,
    'agotadas las continuaciones el encargo queda incierto',
  );
  assert.equal(capDone.runs.at(-1).status, 'uncertain');
  await stateForContinuation.harness.commit(async (tx) => {
    const sdoc = await tx.doc(stateForContinuation.SessionsDoc);
    delete sdoc.sessions[session.id].continuation;
  }, ctx());

  const { session: holdSession } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  await scheduler.schedule({ action: 'pause' }, holdSession.id, { taskId: 'queue-hold-pause' });
  const heldCut = await scheduler.schedule(
    { action: 'enqueue', content: 'Seguir el encargo cortado' },
    holdSession.id,
    { taskId: 'queue-hold' },
  );
  let holdHanging = false;
  let holdContext = '';
  faux.setResponses([
    (_, { signal }) =>
      waitForAbort(signal, () => {
        holdHanging = true;
      }),
    (context) => {
      holdContext = JSON.stringify(context.messages);
      return fauxAssistantMessage('Encargo de cola reanudado');
    },
  ]);
  await scheduler.schedule({ action: 'resume' }, holdSession.id, { taskId: 'queue-hold-resume' });
  await until(() => holdHanging);
  await stateForContinuation.harness.commit(async (tx) => {
    const sdoc = await tx.doc(stateForContinuation.SessionsDoc);
    sdoc.sessions[holdSession.id].continuation = {
      reason: 'tool_budget',
      rounds: 40,
      pending_steps: ['Cerrar el corte'],
      created_at: Date.now(),
    };
    const tdoc = await tx.doc(stateForContinuation.TasksDoc);
    tdoc.tasks[heldCut.scheduled.id].continuation_rounds = 3;
  }, ctx());
  await runtime.handlers.agent_turn_cancel({ session_id: holdSession.id });
  const holdTasks = async () => (await runtime.handlers.agent_tasks_list({ session_id: holdSession.id })).tasks;
  const holdQueue = async () =>
    (await runtime.handlers.agent_tasks_list({ session_id: holdSession.id })).queues.find(
      (queue) => queue.session_id === holdSession.id,
    );
  await until(async () => {
    const task = (await holdTasks()).find((item) => item.id === heldCut.scheduled.id);
    return task?.status === 'pending' && (await holdQueue())?.paused_reason === 'continuation';
  });
  const heldPending = (await holdTasks()).find((item) => item.id === heldCut.scheduled.id);
  assert.equal(heldPending.continuation_rounds, 3, 'el tope conserva las rondas para la reanudación manual');
  assert.equal(heldPending.runs.length, 0, 'aguardar la cola no registra una corrida incierta');
  assert.match(heldPending.last_error, /Reanuda la cola/);
  await scheduler.schedule({ action: 'resume' }, holdSession.id, { taskId: 'queue-hold-resume-2' });
  await until(async () => (await holdTasks()).find((item) => item.id === heldCut.scheduled.id)?.status === 'to_verify');
  assert.match(holdContext, /Checkpoint registrado por Antares/, 'reanudar la cola inyecta el checkpoint');
  assert.match(holdContext, /Cerrar el corte/);
};
