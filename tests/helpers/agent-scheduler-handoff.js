'use strict';

const assert = require('node:assert/strict');
const { handlers } = require('../../electron/agent-runtime');
const scheduler = require('../../electron/agent-tasks');

module.exports = async function verifyHandoff({ faux, fauxAssistantMessage, fauxToolCall, until, future }) {
  const { session } = await handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  const list = async () => (await handlers.agent_tasks_list({ session_id: session.id })).tasks;

  const askTask = await handlers.agent_tasks_save({
    session_id: session.id,
    content: 'Encargo que necesita un dato del usuario',
    due_at: future,
  });
  let replyContext = '';
  faux.setResponses([
    () =>
      fauxAssistantMessage([
        fauxToolCall('task_report', { status: 'needs_input', detail: '¿A qué mes corresponde el informe?' }),
      ], { stopReason: 'toolUse' }),
    () => fauxAssistantMessage('Preparé el borrador pero falta un dato.'),
    (context) => {
      replyContext = JSON.stringify(context.messages);
      return fauxAssistantMessage('Informe de marzo terminado');
    },
  ]);
  await handlers.agent_tasks_run({ id: askTask.scheduled.id });
  await until(async () => (await list()).find((task) => task.id === askTask.scheduled.id)?.status === 'needs_input');
  const asking = (await list()).find((task) => task.id === askTask.scheduled.id);
  assert.equal(asking.question, '¿A qué mes corresponde el informe?', 'la pregunta queda registrada en el encargo');
  assert.match(asking.output, /Preparé el borrador/, 'el resultado parcial queda visible sin abrir la sesión');
  assert.equal(asking.runs.at(-1).status, 'needs_input');
  await assert.rejects(
    handlers.agent_tasks_respond({ id: askTask.scheduled.id, response: '' }),
    /Indica el encargo y tu respuesta/,
  );
  await handlers.agent_tasks_respond({ id: askTask.scheduled.id, response: 'Marzo' });
  await until(async () => (await list()).find((task) => task.id === askTask.scheduled.id)?.status === 'to_verify');
  assert.match(
    replyContext,
    /¿A qué mes corresponde el informe\?/,
    'la respuesta reutiliza la entrega con la pregunta',
  );
  assert.match(replyContext, /Respuesta: Marzo/);
  assert.match(replyContext, /No es un encargo nuevo/);
  const answered = (await list()).find((task) => task.id === askTask.scheduled.id);
  assert.equal(answered.output, 'Informe de marzo terminado', 'el resultado final sustituye al parcial');
  assert.equal(answered.question, undefined, 'la pregunta se limpia al completarse');
  assert.deepEqual(
    answered.events.map((event) => event.to),
    ['delivering', 'needs_input', 'delivering', 'to_verify'],
    'el log de eventos registra cada transición',
  );
  await handlers.agent_tasks_verify({ id: askTask.scheduled.id });
  const verified = (await list()).find((task) => task.id === askTask.scheduled.id);
  assert.equal(verified.status, 'delivered', 'la verificación humana cierra el encargo');
  assert.equal(verified.events.at(-1).to, 'delivered');
  const reverified = await handlers.agent_tasks_verify({ id: askTask.scheduled.id });
  assert.equal(reverified.verified, true, 'verificar un encargo ya entregado es idempotente');
  await assert.rejects(
    handlers.agent_tasks_respond({ id: askTask.scheduled.id, response: 'Otra cosa' }),
    /no está esperando una respuesta/,
    'responder un encargo que ya no espera es un error de validación',
  );

  const blockedTask = await handlers.agent_tasks_save({
    session_id: session.id,
    content: 'Encargo que no puede continuar',
    due_at: future,
  });
  faux.setResponses([
    () => fauxAssistantMessage('Lo intenté de dos formas.\nBLOQUEADO: Falta la credencial del servicio externo.'),
  ]);
  await handlers.agent_tasks_run({ id: blockedTask.scheduled.id });
  await until(async () => (await list()).find((task) => task.id === blockedTask.scheduled.id)?.status === 'blocked');
  const blockedDone = (await list()).find((task) => task.id === blockedTask.scheduled.id);
  assert.match(blockedDone.last_error, /Falta la credencial/, 'el bloqueo lleva el motivo');
  assert.equal(blockedDone.runs.at(-1).status, 'blocked');
  faux.setResponses([() => fauxAssistantMessage('Credencial aplicada, encargo terminado')]);
  await handlers.agent_tasks_run({ id: blockedTask.scheduled.id });
  await until(async () => (await list()).find((task) => task.id === blockedTask.scheduled.id)?.status === 'to_verify');
  assert.equal(
    (await list()).find((task) => task.id === blockedTask.scheduled.id).output,
    'Credencial aplicada, encargo terminado',
    're-ejecutar un bloqueado produce un resultado nuevo',
  );

  await scheduler.schedule({ action: 'pause' }, session.id, { taskId: 'queue-handoff-pause' });
  const queuedQuestion = await scheduler.schedule(
    { action: 'enqueue', content: 'Encargo en cola con pregunta' },
    session.id,
    { taskId: 'queue-handoff' },
  );
  const queuedAfter = await scheduler.schedule(
    { action: 'enqueue', content: 'Encargo en cola posterior' },
    session.id,
    { taskId: 'queue-handoff' },
  );
  faux.setResponses([
    () => fauxAssistantMessage('NECESITA ENTRADA: ¿Confirmo el envío?'),
    () => fauxAssistantMessage('Posterior terminado'),
    (context) => {
      assert.match(JSON.stringify(context.messages), /Respuesta: Sí/, 'la cola reutiliza la entrega para la respuesta');
      return fauxAssistantMessage('Envío confirmado');
    },
  ]);
  await scheduler.schedule({ action: 'resume' }, session.id, { taskId: 'queue-handoff-resume' });
  await until(
    async () => (await list()).find((task) => task.id === queuedQuestion.scheduled.id)?.status === 'needs_input',
  );
  await until(async () => (await list()).find((task) => task.id === queuedAfter.scheduled.id)?.status === 'to_verify');
  await handlers.agent_tasks_respond({ id: queuedQuestion.scheduled.id, response: 'Sí' });
  await until(
    async () => (await list()).find((task) => task.id === queuedQuestion.scheduled.id)?.status === 'to_verify',
  );
  await handlers.agent_tasks_verify({ id: queuedQuestion.scheduled.id });
  assert.equal((await list()).find((task) => task.id === queuedQuestion.scheduled.id)?.status, 'delivered');

  await assert.rejects(handlers.agent_tasks_save({
    session_id: session.id, kind: 'queue', content: 'Anexo de muestra',
    procedure_id: 'procedure-test', procedure_version: 2,
  }), /procedimiento cambió/);
  await handlers.agent_tools_set({ session_id: session.id, names: ['canvas_list', 'task_schedule', 'task_report'] });
  faux.setResponses([
    () => fauxAssistantMessage([
      fauxToolCall('canvas_list', {}),
      fauxToolCall('task_schedule', { action: 'enqueue', content: 'No se debe crear' }),
    ], { stopReason: 'toolUse' }),
    () => fauxAssistantMessage('Consulté los planos de muestra.'),
  ]);
  const { scheduled: trial } = await handlers.agent_tasks_save({
    session_id: session.id, kind: 'queue', content: 'Anexo de muestra',
    procedure_id: 'procedure-test', procedure_version: 1,
  });
  const routine = { session_id: session.id, content: 'Revisar los planos de producción',
    due_at: future, every_minutes: 1440, trial_id: trial.id };
  await assert.rejects(handlers.agent_tasks_save(routine), /Verifica la prueba/);
  await until(async () => (await list()).find((task) => task.id === trial.id)?.status === 'to_verify');
  const { messages } = await handlers.agent_messages_list({ session_id: session.id });
  const calls = messages.flatMap((message) => message.tool_calls ?? []);
  const reading = calls.findLast((call) => call.name === 'canvas_list');
  assert.equal(reading?.status, 'done', reading?.result || 'la prueba ejecuta la lectura');
  const effect = calls.findLast((call) => call.name === 'task_schedule');
  assert.match(effect?.result || '', /solo admite lecturas/);
  assert.ok(!(await list()).some((task) => task.content === 'No se debe crear'));
  await handlers.agent_tasks_verify({ id: trial.id });
  const { scheduled: created } = await handlers.agent_tasks_save(routine);
  assert.equal(created.trial_id, trial.id);
  assert.match(created.content, /Consultar los planos/);
  assert.doesNotMatch(created.content, /Anexo de muestra/);

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('canvas_list', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxToolCall('task_report', { status: 'noop' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('El anexo de muestra no tiene novedades.'),
  ]);
  const { scheduled: cleanTrial } = await handlers.agent_tasks_save({
    session_id: session.id, kind: 'queue', content: 'Anexo limpio',
    procedure_id: 'procedure-test', procedure_version: 1,
  });
  await until(async () => (await list()).find((task) => task.id === cleanTrial.id)?.status === 'delivered');
  await assert.rejects(handlers.agent_tasks_save({ ...routine, trial_id: cleanTrial.id }), /Verifica la prueba/);
  await handlers.agent_tasks_verify({ id: cleanTrial.id });
  await assert.rejects(handlers.agent_tasks_save({ ...routine, trial_id: cleanTrial.id }), /Verifica la prueba/);
  const cleanRun = (await list()).find((task) => task.id === cleanTrial.id).runs.at(-1);
  await handlers.agent_tasks_verify({ id: cleanTrial.id, run_id: cleanRun.id });
  const confirmed = await handlers.agent_tasks_save({ ...routine, trial_id: cleanTrial.id });
  assert.equal(confirmed.scheduled.trial_id, cleanTrial.id);
};
