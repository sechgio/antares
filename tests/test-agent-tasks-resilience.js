'use strict';
require('./helpers/agent-test-timing').useFastAgentTiming();

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const runner = require('../electron/agent-schedule-runner');
const events = require('../electron/agent-events-fire');
const rooms = require('../electron/agent-rooms');
const work = require('../electron/agent-work');
const { conversation, ctx } = require('../electron/agent-shared');

const inventoryText = 'Inventario comprobado';
const inventoryDigest = createHash('sha256').update(inventoryText).digest('hex');
const inventoryPath = (task) => path.join(os.tmpdir(), `inventario-${task.id}.txt`);

async function until(check, diagnose) {
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (diagnose) console.error('DIAGNÓSTICO:', await diagnose());
  throw new Error('El encargo no terminó a tiempo');
}

async function verifyIndependentPasses() {
  const original = [events.drainTaskEvents, rooms.tickRooms, work.deliverPending];
  const advances = [];
  const blocked = Promise.withResolvers();
  let calls = 0;
  events.drainTaskEvents = async () => {
    calls++;
    if (calls === 1) throw new Error('Fallo de eventos simulado');
    await blocked.promise;
  };
  rooms.tickRooms = async () => advances.push('sala');
  work.deliverPending = async () => advances.push('correo');
  let pending;
  let next;
  try {
    await Promise.allSettled([runner.tick()]);
    assert.deepEqual(advances, ['sala', 'correo'], 'un fallo de eventos deja avanzar salas y correo');
    pending = runner.tick();
    await until(() => calls === 2 && advances.length === 4);
    let advanced = false;
    next = runner.tick().then(() => {
      advanced = true;
    });
    await until(() => advanced);
    assert.equal(calls, 2, 'el siguiente ciclo no repite el drenaje en curso');
    assert.deepEqual(advances, ['sala', 'correo', 'sala', 'correo', 'sala', 'correo']);
  } finally {
    blocked.resolve();
    await Promise.allSettled([pending, next]);
    [events.drainTaskEvents, rooms.tickRooms, work.deliverPending] = original;
  }
}

async function leaveAdmittedContinuation(session, task, requestId, faux, fauxAssistantMessage, fauxToolCall) {
  const { harness, TasksDoc } = runtime._internal.state();
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('task_report', { status: 'done' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage('Continuación entregada antes de cerrar'),
  ]);
  const conv = await conversation(session.id);
  const nextRequestId = `${requestId}:cont1`;
  await harness.commit(async (tx) => {
    const current = (await tx.doc(TasksDoc)).tasks[task.id];
    current.status = 'delivering';
    current.current_request_id = requestId;
    current.admitting_request_id = nextRequestId;
    const placed = await tx.appendEntry(conv.id, {
      kind: 'pi.user',
      model: [{ role: 'user', content: 'Primera parte del encargo', timestamp: Date.now() }],
    });
    const file = inventoryPath(task);
    const write = fauxToolCall('fs_write', { path: file, content: inventoryText });
    await tx.appendEntry(conv.id, {
      kind: 'pi.assistant',
      model: [fauxAssistantMessage([write], { stopReason: 'toolUse' })],
    });
    const receipt = { saved_path: file, criterion: 'file_content', verified: true, sha256: inventoryDigest };
    await tx.appendEntry(conv.id, {
      kind: 'pi.tool-result',
      model: [{
        role: 'toolResult', toolName: 'fs_write', toolCallId: write.id, isError: false, timestamp: Date.now(),
        content: [{ type: 'text', text: JSON.stringify(receipt) }],
      }],
    });
    await tx.createSubmission({
      conversationId: conv.id,
      type: 'input',
      requestId,
      entry: placed.id,
      status: 'unanswered',
      reason: 'aborted',
    });
  }, ctx());
  const placed = await conv.submit(
    { type: 'input', content: `Continuación de inventario ${task.id}`, requestId: nextRequestId },
    ctx(),
  );
  await placed.wait(ctx());
}

async function main() {
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-resilience-'));
  const dbPath = path.join(dir, 'agent.sqlite');
  const canvasList = { name: 'canvas_list', kind: 'backend', module: 'documents', gated: false, replay_safe: true, inputSchema: { type: 'object' } };
  const bridge = async (method, params) => {
    if (method === 'agent_internal_tools') return { tools: [canvasList] };
    if (method === 'agent_internal_approval_ensure' && params.method === 'task_report')
      return require('./helpers/manual-approval')(params);
    if (method.startsWith('agent_internal_approval') && method !== 'agent_internal_approvals_pending') {
      return { approval: { id: 'ap-1', session_id: params.session_id, call_id: params.call_id, status: 'pending' } };
    }
    if (method === 'agent_internal_dispatch') {
      if (params.meta) return { execute: 'meta', dispatch: { op_id: `op-${params.call_id}`, status: 'running' } };
      return { result: JSON.stringify({ documents: [] }) };
    }
    if (method === 'agent_internal_dispatch_finish') return { result: params.result };
    if (method === 'agent_internal_dispatch_result') return { result: JSON.stringify({ documents: [] }) };
    if (method === 'agent_internal_provider')
      return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_effects') return { dispatches: [] };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_memory_context') return { context: '' };
    if (method === 'agent_internal_memory_capture_input') return { skip: true };
    if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [], context: '' };
    if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
    if (method === 'agent_internal_activity') return { attention: {} };
    if (method === 'agent_internal_profile_usage') return { tokens: 0 };
    if (method === 'agent_internal_grants_add') return { granted: [], rejected: [] };
    throw new Error(`Puente inesperado: ${method}`);
  };
  const open = async () => {
    const faux = fauxProvider();
    runtime._internal._providerOverrides.set('faux', faux.provider);
    await runtime.open({ dir, storage: await openNodeSqliteStorage(dbPath), bridge, skipImport: true });
    return faux;
  };
  try {
    let faux = await open();
    const tasks = require('../electron/agent-tasks');
    await tasks.stop();
    const { profile } = await runtime.handlers.agent_profile_save({
      name: 'Vigía',
      instructions: 'Vigila y reporta',
      tools: null,
    });
    const { session } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      profile_id: profile.id,
    });
    await runtime.handlers.agent_session_permissions_set({ id: session.id, permission_mode: 'full' });
    const taskOf = async (id) => (await runtime.handlers.agent_tasks_list({})).tasks.find((item) => item.id === id);

    const { session: queuedSession } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    const { scheduled: ackAuditTask } = await tasks.schedule(
      { action: 'enqueue', content: 'Prueba de confirmación de cola' },
      queuedSession.id,
      { taskId: 'queue-audit-ack' },
    );
    const before = runtime._internal.state();
    const getConversation = before.harness.conversation;
    const requestId = 'queue:' + ackAuditTask.id;
    let lostAck = false;
    let activeRun;
    before.harness.conversation = async function (...args) {
      const conv = await getConversation.apply(this, args);
      if (!conv) return conv;
      return new Proxy(conv, {
        get(target, key) {
          const method = Reflect.get(target, key, target);
          if (key === 'submit') return async (draft, context) => {
            if (draft.requestId === requestId) activeRun = (await taskOf(ackAuditTask.id)).active_run_id;
            const placed = await method.call(target, draft, context);
            if (draft.requestId === requestId && !lostAck) {
              lostAck = true;
              throw new Error('Respuesta de admisión de cola interrumpida');
            }
            return placed;
          };
          return typeof method === 'function' ? method.bind(target) : method;
        },
      });
    };
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('task_report', { status: 'done' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Resultado de la corrida admitida'),
    ]);
    try {
      await runner.tick();
      assert(lostAck, 'la falla se inyectó después de la admisión');
      const conv = await conversation(queuedSession.id);
      await conv.waitForIdle(before.ctx);
      await runner.tick();
      const stored = await before.harness.commit((tx) => tx.submissionByRequest(conv.id, requestId), before.ctx);
      const current = await taskOf(ackAuditTask.id);
      assert.equal(stored.status, 'done');
      assert.equal(current.status, 'to_verify', 'una corrida admitida conserva su resultado si falta la confirmación');
      assert.equal(current.runs.length, 1);
      assert.equal(current.runs[0].id, activeRun, 'el resultado conserva la identidad pública de la corrida activa');
    } finally {
      before.harness.conversation = getConversation;
    }


    const { scheduled: resuming } = await runtime.handlers.agent_tasks_save({
      session_id: session.id,
      content: 'Conciliar inventario',
      due_at: new Date(Date.now() + 60000).toISOString(),
    });
    const { scheduled: queuedResume } = await tasks.schedule(
      { action: 'enqueue', content: 'Conciliar inventario en cola' },
      session.id,
      { taskId: 'queue-reconcile' },
    );
    await leaveAdmittedContinuation(
      session,
      resuming,
      `schedule:${resuming.id}:${resuming.due_at}`,
      faux,
      fauxAssistantMessage,
      fauxToolCall,
    );
    await leaveAdmittedContinuation(
      session,
      queuedResume,
      `queue:${queuedResume.id}`,
      faux,
      fauxAssistantMessage,
      fauxToolCall,
    );
    await runtime.shutdown();
    faux = await open();
    await tasks.stop();
    await runner.tick();
    await runner.tick();
    const { messages } = await runtime.handlers.agent_messages_list({ session_id: session.id });
    for (const task of [resuming, queuedResume]) {
      const settled = await taskOf(task.id);
      assert.equal(settled.status, 'to_verify', 'reabrir recupera la continuación ya admitida');
      assert.equal(settled.output, 'Continuación entregada antes de cerrar');
      assert.equal(settled.runs.length, 1, 'la continuación produce un solo resultado');
      assert.deepEqual(settled.runs[0].evidence, {
        status: 'checked',
        outputs: [{ criterion: 'file_content', target: inventoryPath(task), version: inventoryDigest }],
      });
      assert.equal(
        messages.filter((message) => message.content === `Continuación de inventario ${task.id}`).length,
        1,
        'la conversación conserva una sola continuación',
      );
    }
    console.log('[PASS] Rutinas y cola recuperan una continuación ya admitida con un solo resultado.');
    await verifyIndependentPasses();
    console.log('[PASS] Salas y correo avanzan con el drenaje de eventos fallido u ocupado.');

    const soon = new Date(Date.now() + 1200).toISOString();
    const { scheduled: noopOnce } = await runtime.handlers.agent_tasks_save({
      session_id: session.id,
      content: 'Repasa el panel y avisa solo si hay anomalías',
      due_at: soon,
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('canvas_list', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('task_report', { status: 'noop' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Repasé el panel; no hay nada nuevo.'),
    ]);
    tasks.start();
    await until(
      async () => ['delivered', 'to_verify'].includes((await taskOf(noopOnce.id))?.status),
      async () => {
        const t = await taskOf(noopOnce.id);
        const msgs = await runtime.handlers.agent_messages_list({ session_id: session.id });
        const all = await runtime.handlers.agent_tasks_list({});
        return JSON.stringify({
          buscado: noopOnce.id,
          tipo: typeof noopOnce.id,
          listados: all.tasks.map((x) => [x.id, x.status]),
          total: all.tasks.length,
          status: t?.status,
          runs: t?.runs,
          error: t?.last_error,
          messages: msgs.messages.map((m) => ({
            role: m.role || m.kind,
            content: String(m.content || '').slice(0, 50),
            tools: (m.tool_calls || []).map((c) => c.name + ':' + c.status),
          })),
        }).slice(0, 1500);
      },
    );
    await tasks.stop();
    const settled = await taskOf(noopOnce.id);
    assert.equal(settled.status, 'delivered', 'un noop no exige verificación del usuario');
    assert.equal(settled.runs.at(-1).noop, true, 'la corrida queda marcada como sin novedad');
    assert.equal(settled.runs.at(-1).status, 'delivered');
    assert.equal(settled.output, undefined, 'el noop no guarda salida en el encargo');
    const { messages: noopMessages } = await runtime.handlers.agent_messages_list({ session_id: session.id });
    assert.ok(!noopMessages.some((message) => message.content.includes('Encargo programado: Repasa el panel')));

    const { scheduled: routine } = await runtime.handlers.agent_tasks_save({
      session_id: session.id,
      content: 'Vigila el panel cada cinco minutos',
      due_at: new Date(Date.now() + 1200).toISOString(),
      every_minutes: 5,
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('canvas_list', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('task_report', { status: 'noop' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Sin novedad.'),
    ]);
    tasks.start();
    await until(async () => (await taskOf(routine.id))?.runs?.length > 0);
    await tasks.stop();
    const cycled = await taskOf(routine.id);
    assert.equal(cycled.status, 'pending', 'la rutina noop sigue su ciclo');
    assert.ok(cycled.due_at > Date.now() - 1000, 'la siguiente ocurrencia queda en el futuro');
    assert.equal(cycled.runs.at(-1).noop, true);
    assert.equal(cycled.output, undefined);
    await runtime.handlers.agent_tasks_cancel({ id: routine.id });

    const { scheduled: fragile } = await runtime.handlers.agent_tasks_save({
      session_id: session.id, content: 'Rutina frágil', cron: '0 8 * * 1',
    });
    const internal = runtime._internal.state();
    await internal.harness.commit(async (tx) => {
      const current = (await tx.doc(internal.TasksDoc)).tasks[fragile.id];
      current.due_at = Date.now() + 1200;
      const at = Date.now() - 60000;
      current.runs = [
        { at: at - 5000, due_at: at - 5000, status: 'uncertain', error: 'caída previa' },
        { at, due_at: at, status: 'uncertain', error: 'caída previa' },
      ];
    }, internal.ctx);
    const providerRegistry = require('../electron/agent-provider-registry');
    const ensureProvider = providerRegistry.ensureProvider;
    providerRegistry.ensureProvider = async (provider, model) => {
      if (model === 'faux-1') throw new Error('Proveedor temporalmente no disponible');
      return ensureProvider(provider, model);
    };
    try {
      tasks.start();
      await until(async () => (await taskOf(fragile.id))?.status === 'blocked');
      await tasks.stop();
    } finally {
      providerRegistry.ensureProvider = ensureProvider;
    }
    const halted = await taskOf(fragile.id);
    assert.equal(halted.timezone, 'America/Lima');
    assert.equal(halted.paused, true);
    assert.equal(halted.status, 'blocked', 'tres fallos consecutivos detienen la rutina');
    assert.match(
      halted.last_error,
      /3 fallos consecutivos.*ejecútalo a mano/,
      'la bandeja recibe el motivo y cómo reanudar',
    );
    assert.ok(
      halted.events.some((event) => event.to === 'blocked' && /3 fallos consecutivos/.test(event.reason || '')),
      'el motivo explica la detención y cómo reanudar',
    );
    assert.equal(
      halted.runs.filter((run) => run.status === 'uncertain' || run.status === 'failed').length,
      3,
      'la racha mezcla fallos previos al disparo y entregas inciertas',
    );
    assert.equal(halted.runs.at(-1).status, 'failed', 'el proveedor caído se registra como fallo de arranque');
    const { scheduled: rerun } = await runtime.handlers.agent_tasks_run({ id: fragile.id });
    assert.ok(!rerun.paused);
    assert.equal(rerun.status, 'pending', 'el usuario puede reanudar la rutina detenida');
    await runtime.handlers.agent_tasks_cancel({ id: fragile.id });

    const { scheduled: interrupted } = await runtime.handlers.agent_tasks_save({
      session_id: session.id,
      content: 'Encargo interrumpido',
      due_at: new Date(Date.now() + 1200).toISOString(),
    });
    await internal.harness.commit(async (tx) => {
      const doc = await tx.doc(internal.TasksDoc);
      const current = doc.tasks[interrupted.id];
      current.status = 'delivering';
      current.claim_id = 'stale-claim';
      delete current.current_request_id;
    }, internal.ctx);
    await runtime.shutdown();
    faux = await open();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('task_report', { status: 'done' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Encargo recuperado tras la reapertura'),
    ]);
    await until(async () => ['delivered', 'to_verify'].includes((await taskOf(interrupted.id))?.status));
    const recovered = await taskOf(interrupted.id);
    assert.equal(recovered.status, 'to_verify', 'el encargo interrumpido completa su entrega tras reabrir');
    assert.ok(
      recovered.events.some((event) => /se reanuda al abrir/.test(event.reason || '')),
      'la reanudación queda anotada en los eventos',
    );
    assert.ok(
      !recovered.runs.some((run) => run.status === 'uncertain'),
      'la interrupción por cierre no cuenta como fallo de la rutina',
    );
    assert.equal(recovered.output, 'Encargo recuperado tras la reapertura');
    await tasks.stop();
    const { scheduled: source } = await runtime.handlers.agent_tasks_save({
      session_id: session.id, content: 'Origen del encadenamiento',
      due_at: new Date(Date.now() + 60000).toISOString(), every_minutes: 1, silent: true,
    });
    const { session: destination } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    await runtime.handlers.agent_tasks_queue({ session_id: destination.id, action: 'pause' });
    const botTriggers = tasks.TOOL.inputSchema.properties.trigger.properties.type.enum;
    assert.ok(botTriggers.includes('task_result_new') && botTriggers.includes('task_result_verified'));
    assert.ok(!botTriggers.includes('task_completed'), 'el Bot solo encadena rutinas por resultado nuevo o verificado');
    const dependents = {};
    for (const type of ['task_completed', 'task_result_new', 'task_result_verified']) {
      const { scheduled } = await runtime.handlers.agent_tasks_save({
        session_id: destination.id, content: type, trigger: { type, task_id: source.id },
      });
      dependents[type] = scheduled.id;
    }
    const children = async (type) =>
      (await runtime.handlers.agent_tasks_list({ session_id: destination.id })).tasks.filter(
        (task) => task.origin_task_id === dependents[type],
      );
    const run = async (status) => {
      const previous = (await taskOf(source.id)).runs.at(-1)?.id;
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall('canvas_list', {})], { stopReason: 'toolUse' }),
        fauxAssistantMessage([fauxToolCall('task_report', { status })], { stopReason: 'toolUse' }),
        fauxAssistantMessage('Resultado de la corrida'),
      ]);
      await runtime.handlers.agent_tasks_run({ id: source.id });
      await until(async () => {
        await runner.tick();
        const latest = (await taskOf(source.id)).runs.at(-1);
        return latest && latest.id !== previous && latest.status === 'delivered';
      });
      await events.drainTaskEvents();
    };
    const drain = events.drainTaskEvents;
    events.drainTaskEvents = async () => {};
    try {
      await run('done');
      assert.equal((await children('task_completed')).length, 0);
      assert.equal((await children('task_result_new')).length, 0);
    } finally {
      events.drainTaskEvents = drain;
    }
    await runtime.shutdown();
    faux = await open();
    await tasks.stop();
    await Promise.all([events.drainTaskEvents(), events.drainTaskEvents()]);
    assert.equal((await children('task_result_new')).length, 1, 'la entrega pendiente sobrevive al reinicio y es idempotente');
    const firstRun = (await taskOf(source.id)).runs.at(-1);
    const { harness, TasksDoc } = runtime._internal.state();
    await harness.commit(async (tx) => {
      const doc = await tx.doc(TasksDoc);
      events.pendTaskEvent(doc, doc.tasks[source.id], firstRun, 'task_result_new');
    }, ctx());
    await events.drainTaskEvents();
    assert.equal((await children('task_result_new')).length, 1, 'el drenaje de una reentrega conserva un solo hijo');
    const repeated = await events.fireEvent({ type: 'task_result_new', task_id: source.id, run_id: firstRun.id });
    assert.equal(repeated.fired, 0);
    assert.equal((await children('task_result_new')).length, 1, 'una reentrega del mismo evento conserva un solo hijo');
    await run('noop');
    assert.equal((await children('task_completed')).length, 2, 'el disparador anterior conserva el noop');
    assert.equal((await children('task_result_new')).length, 1, 'el noop no genera un resultado nuevo');
    assert.equal((await children('task_result_verified')).length, 0, 'ninguna corrida se verifica sola');
    await assert.rejects(runtime.handlers.agent_tasks_verify({ id: source.id, run_id: (await taskOf(source.id)).runs.at(-1).id }));
    await run('done');
    await runtime.handlers.agent_tasks_verify({ id: source.id, run_id: firstRun.id });
    await runtime.handlers.agent_tasks_verify({ id: source.id, run_id: firstRun.id });
    await events.drainTaskEvents();
    assert.equal((await children('task_result_verified')).length, 1, 'verificar una corrida anterior desbloquea el destino una vez');
    assert.equal((await taskOf(source.id)).runs.find((entry) => entry.id === firstRun.id).verified_at > 0, true);
    assert.equal((await taskOf(source.id)).runs.at(-1).verified_at, undefined, 'la corrida más reciente sigue por verificar');
    for (let i = 0; i < 10; i++) await run('done');
    assert.equal((await children('task_result_new')).length, 12);
    assert.equal(new Set((await children('task_result_new')).map((task) => task.id)).size, 12);
    assert.equal((await taskOf(source.id)).runs.length, 10);
    console.log('[PASS] Encadenamiento: 12 resultados, reinicio, reentrega y verificación por corrida.');
    console.log('[PASS] resiliencia: noop único y en rutina, circuit breaker y reanudación al abrir.');
  } finally {
    await runtime.shutdown().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
