'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const tasks = require('../electron/agent-tasks');
const { conversation } = require('../electron/agent-shared');
const projection = require('../electron/agent-projection');
const work = require('../electron/agent-work');

async function until(check, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('La espera no terminó a tiempo');
}

function lastUser(context) {
  const users = (context.messages || []).filter((message) => message.role === 'user');
  return users.length ? (typeof users.at(-1).content === 'string' ? users.at(-1).content
    : (users.at(-1).content || []).filter((block) => block.type === 'text').map((block) => block.text).join('\n')) : '';
}

async function verifyAdmissionRecovery(file, reopen) {
  await tasks.stop();
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  const { item } = await work.act(
    'work_item',
    { action: 'add', title: 'Inventario', done_means: 'Listado revisado' },
    session.id,
  );
  const content = 'No modificar los originales al revisar @canvas';
  const statusRequest = { session_id: session.id, request_id: 'recover-message' };
  const request = { ...statusRequest, content, attachments: ['fixture-file'] };
  runtime._internal.shared.attachments.set('fixture-file', { kind: 'files', path: file, created: Date.now() });
  const { harness, SessionsDoc, WorkDoc, ctx } = runtime._internal.state();
  const commit = harness.commit;
  let failedCommits = 0;
  let original;
  harness.commit = (action, context) =>
    commit(async (tx) => {
      const result = await action(tx);
      if ((await tx.doc(SessionsDoc)).sessions[session.id]?.title === content) {
        failedCommits++;
        throw new Error('Corte al cerrar la admisión');
      }
      return result;
    }, context);
  try {
    await assert.rejects(runtime.handlers.agent_message_send(request), /Corte al cerrar la admisión/);
    await until(() => failedCommits >= 2, 5_000);
    const conv = await conversation(session.id);
    original = await harness.commit((tx) => tx.submissionByRequest(conv.id, request.request_id), ctx);
    assert.equal(original.status, 'placed', 'el modelo espera mientras la condición admitida no se puede aplicar');
    assert.deepEqual(await runtime.handlers.agent_message_status(statusRequest), { status: 'finalizing' });
    const { sessions } = await runtime.handlers.agent_sessions_list();
    assert.equal(sessions.find(({ id }) => id === session.id).title, 'Conversación');
    const doc = await harness.snapshot(WorkDoc, ctx);
    assert.equal(doc.items[item.id].version, item.version, 'el expediente y el título se confirman juntos');
  } finally {
    harness.commit = commit;
  }
  if (reopen) {
    await runtime.shutdown();
    runtime._internal.shared.attachments.delete('fixture-file');
    await reopen();
    await tasks.stop();
    const restored = (await runtime.handlers.agent_sessions_list()).sessions.find(({ id }) => id === session.id);
    assert.equal(restored.title, content, 'el arranque completa el registro antes del reintento');
  }
  const replay = { ...request, content: 'Ahora puedes modificar los originales', attachments: ['adjunto-caducado'] };
  for (const receipt of await Promise.all(
    [replay, request].map((intent) => runtime.handlers.agent_message_send(intent)),
  )) {
    assert.equal(receipt.accepted, true);
    assert.equal(receipt.duplicate, true);
    assert.equal(receipt.receipt.submission_id, original.id, 'el reintento confirma el envío original');
    assert.equal(receipt.receipt.entry_id, original.entry, 'el reintento confirma la misma entrada');
  }
  const status = await runtime.handlers.agent_message_status(statusRequest);
  assert.equal(status.submission_id, original.id);
  assert.equal(status.entry_id, original.entry);
  assert.deepEqual(await runtime.handlers.agent_message_status({ ...statusRequest, request_id: 'unknown' }), { status: 'missing' });
  const { sessions } = await runtime.handlers.agent_sessions_list();
  assert.equal(sessions.find(({ id }) => id === session.id).title, content, 'el título viene del mensaje admitido');
  const chat = await runtime.handlers.agent_messages_list({ session_id: session.id });
  assert.deepEqual(
    chat.messages.filter((message) => message.role === 'user').map((message) => message.content),
    [content],
  );
  assert.deepEqual(chat.context.modules, [{ id: 'canvas', label: 'Canvas' }]);
  const recovered = await work.act('work_item', { action: 'show', id: item.id }, session.id);
  assert.equal(recovered.item.user_conditions.length, 1);
  assert.equal(recovered.item.user_conditions[0].text, content);
  assert.equal(runtime._internal.shared.attachments.has('fixture-file'), false, 'el adjunto original queda consumido');
  await runtime.handlers.agent_session_rename({ id: session.id, title: 'Inventario revisado' });
  await runtime.handlers.agent_message_send(request);
  const renamed = (await runtime.handlers.agent_sessions_list()).sessions.find(({ id }) => id === session.id);
  assert.equal(renamed.title, 'Inventario revisado', 'un nuevo reintento conserva el título editado');
}

async function verifyConcurrentAdmission(file) {
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  runtime._internal.shared.attachments.set('fixture-concurrent', { kind: 'files', path: file, created: Date.now() });
  const request = {
    session_id: session.id,
    request_id: 'concurrent-message',
    content: 'Revisa el inventario',
    attachments: ['fixture-concurrent'],
  };
  const receipts = await Promise.all([request, request].map((intent) => runtime.handlers.agent_message_send(intent)));
  assert.ok(receipts.every(({ accepted }) => accepted));
  assert.equal(receipts.filter(({ duplicate }) => duplicate).length, 1);
}

async function verifyDuringGeneration(faux, fauxAssistantMessage, steer) {
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  const send = (content, requestId, delivery) => runtime.handlers.agent_message_send({
    session_id: session.id, content, request_id: requestId, delivery,
  });
  const initial = 'Redacta el informe con el código OBRA-Q7L';
  const update = 'Limítalo a tres puntos y conserva el código anterior';
  const firstAnswer = 'Borrador extenso del primer pedido';
  const release = Promise.withResolvers();
  let signal;
  let revisedRequest;
  faux.setResponses([
    async (_context, options) => {
      signal = options.signal;
      const aborted = Promise.withResolvers();
      signal.addEventListener('abort', aborted.resolve, { once: true });
      await Promise.race([release.promise, aborted.promise]);
      return fauxAssistantMessage(firstAnswer);
    },
    (context) => {
      revisedRequest = JSON.stringify(context.messages);
      return fauxAssistantMessage('OBRA-Q7L: seguridad, materiales y cronograma');
    },
  ]);
  try {
    await send(initial, 'initial');
    await until(() => signal, 5000);
    const sent = await send(update, 'update', steer ? 'steer' : undefined);
    const replayed = await send(update, 'update', steer ? 'steer' : undefined);
    assert.equal(replayed.receipt.submission_id, sent.receipt.submission_id);
    assert.equal(signal.aborted, steer, 'solo la indicación inmediata interrumpe la generación');
    release.resolve();
    await until(() => revisedRequest, 5000);
    await until(async () => !(await runtime.handlers.agent_turn_status({ session_id: session.id })).running);
    assert.ok(revisedRequest.includes(initial) && revisedRequest.includes(update));
    assert.equal(revisedRequest.includes(firstAnswer), !steer);
    const { messages } = await runtime.handlers.agent_messages_list({ session_id: session.id });
    assert.deepEqual(messages.filter(({ role }) => role === 'user').map(({ content }) => content), [initial, update]);
    assert.deepEqual(messages.filter(({ role }) => role === 'assistant').map(({ content }) => content), [
      ...(!steer ? [firstAnswer] : []), 'OBRA-Q7L: seguridad, materiales y cronograma',
    ]);
  } finally {
    release.resolve();
  }
}

async function main() {
  const { fauxProvider, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-message-delivery-'));
  let promptReads = null;
  let grants = 0;
  let losePanelAck = true;
  const panel = { id: 'format', status: 'open' };
  const bridge = async (method, params) => {
    if (method === 'agent_internal_panel_prepare_delivery') {
      assert.equal(params.panel_id, panel.id);
      panel.status = 'answered';
      panel.response = params.response;
      panel.delivery_pending = true;
      return { panel, message: '[panel:format] Opción elegida: PDF' };
    }
    if (method === 'agent_internal_panel_complete_delivery') {
      assert.equal(params.panel_id, panel.id);
      if (losePanelAck) {
        losePanelAck = false;
        throw new Error('Se interrumpió la confirmación del panel');
      }
      panel.delivery_pending = false;
      return { panel };
    }
    if (method === 'agent_internal_tools') return { tools: [
      { name: 'canvas_list', kind: 'backend', gated: false, replay_safe: true, inputSchema: { type: 'object', properties: {} } },
    ] };
    if (method === 'agent_internal_dispatch') return { result: JSON.stringify({ documents: ['Contrato'] }) };
    if (method === 'agent_internal_dispatch_result') return { result: JSON.stringify({ documents: ['Contrato'] }) };
    if (method === 'agent_internal_provider') return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_memory_capture_input') return { since_ts: Date.now() };
    if (method === 'agent_internal_memory_context') return { context: '' };
    if (method === 'agent_internal_grants_add') {
      grants += 1;
      return { granted: params.paths, rejected: [] };
    }
    if (method === 'agent_internal_mentions') {
      if (params.text.includes('@canvas'))
        return { modules: ['canvas'], labels: { canvas: 'Canvas' }, unknown: [], ambiguous: [] };
      promptReads?.push(method);
      await Promise.resolve();
      if (promptReads) assert.ok(promptReads.includes('agent_internal_artifacts'));
      return { modules: [], unknown: ['desconocido'], ambiguous: [] };
    }
    if (method === 'agent_internal_artifacts') {
      promptReads?.push(method);
      return { artifacts: [], questions: [], context: {} };
    }
    if (method === 'agent_internal_activity') return { attention: {} };
    throw new Error(`Puente inesperado: ${method}`);
  };
  const faux = fauxProvider({ models: [{ id: 'faux-1' }] });
  runtime._internal._providerOverrides.set('faux', faux.provider);
  let input = '';
  const respond = async (context) => {
    input = lastUser(context);
    if (input.includes('FASE6: prepara el informe')) {
      await new Promise((resolve) => setTimeout(resolve, 800));
      return fauxAssistantMessage('Informe listo');
    }
    return fauxAssistantMessage('Mensaje recibido');
  };
  faux.setResponses(Array.from({ length: 20 }, () => respond));
  const open = async () => runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true });
  await open();
  const messages = (id) => runtime.handlers.agent_messages_list({ session_id: id });
  const apiFor = (taskId, callId) => ({ taskId, callId, agent: async () => ({ tools: [{ name: 'canvas_list' }] }) });
  try {
    await tasks.stop();
    const { profile } = await runtime.handlers.agent_profile_save({
      name: 'Revisor', instructions: 'FASE6: prepara el informe', tools: null,
    });
    const { session: parent } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    const { session: profiled } = await runtime.handlers.agent_session_create({
      provider: 'faux', model: 'faux-1', profile_id: profile.id,
    });
    for (const session of [parent, profiled]) {
      promptReads = [];
      const plain = await runtime.handlers.agent_message_send({
        session_id: session.id, content: 'Hola', request_id: 'plain',
      });
      assert.deepEqual(plain.mentions, { modules: [], unknown: [], ambiguous: [] });
      assert.deepEqual(promptReads, ['agent_internal_artifacts']);
      await until(async () => !(await runtime.handlers.agent_turn_status({ session_id: session.id })).running);

      promptReads = [];
      const tagged = await runtime.handlers.agent_message_send({
        session_id: session.id, content: 'Usa @desconocido', request_id: 'tagged',
      });
      assert.deepEqual(tagged.mentions.unknown, ['desconocido']);
      assert.deepEqual(promptReads.sort(), ['agent_internal_artifacts', 'agent_internal_mentions']);
      await until(async () => !(await runtime.handlers.agent_turn_status({ session_id: session.id })).running);
      promptReads = null;
    }
    console.log('[PASS] El chat general y el de un agente consultan menciones solo con @ y en paralelo con el contexto.');
    const { profile: writer } = await runtime.handlers.agent_profile_save({ name: 'Redactor', instructions: 'Escribe' });
    await runtime.handlers.agent_tools_set({ session_id: parent.id, names: ['agent_delegate', 'agent_room'] });
    await runtime.handlers.agent_message_send({
      session_id: parent.id, content: `Coordina una sala con @bot:${profile.id} y @bot:${writer.id}.`,
    });
    await until(() => input.includes('Coordina una sala'));
    assert.match(input, /agent_room con turn_order=mentions y kickoff/);
    await until(async () => !(await runtime.handlers.agent_turn_status({ session_id: parent.id })).running);
    await runtime.handlers.agent_message_send({
      session_id: parent.id, content: `¿Quiénes son @bot:${profile.id} y @bot:${writer.id}?`,
    });
    await until(() => input.includes('¿Quiénes son'));
    assert.doesNotMatch(input, /turn_order=mentions/);
    await until(async () => !(await runtime.handlers.agent_turn_status({ session_id: parent.id })).running);

    const delegated = await tasks.delegate(profile, { agent: profile.id, task: 'FASE6: prepara el informe' },
      parent.id, apiFor('fase6-turno-1', 'call-1'), {});
    await tasks.start();
    await until(async () => (await messages(parent.id)).delegations?.[0]?.running === true);
    await assert.rejects(
      tasks.sendMessage({ session_id: delegated.session_id, message: 'FASE6: sin modo', delivery: 'now' }, parent.id, {}),
      /delivery debe ser steer o follow_up/,
      'un modo de entrega desconocido se rechaza',
    );
    const queued = await tasks.sendMessage({
      session_id: delegated.session_id, message: 'FASE6: añade el anexo al terminar', delivery: 'follow_up',
    }, parent.id, apiFor('fase6-mensaje-1', 'call-m1'));
    assert.equal(queued.sent, true);
    assert.equal(queued.delivery, 'follow_up', 'el resultado declara el modo aplicado');
    assert.equal(queued.receipt.recipient_session_id, delegated.session_id);
    assert.match(queued.receipt.request_id, /^delegate-message:/);
    const steered = await tasks.sendMessage({
      session_id: delegated.session_id, message: 'FASE6: usa la plantilla vigente',
    }, parent.id, apiFor('fase6-mensaje-2', 'call-m2'));
    assert.equal(steered.delivery, 'steer', 'sin modo explícito se conserva el turno en curso');
    await until(async () => {
      const entries = JSON.stringify(await projection.allEntries(await conversation(delegated.session_id)));
      return entries.includes('FASE6: añade el anexo al terminar') && entries.includes('FASE6: usa la plantilla vigente');
    });

    console.log('[PASS] agent_message: delivery acepta steer y follow_up, rechaza un modo desconocido, declara el '
      + 'modo aplicado y el mensaje llega al encargo como contexto adicional.');
    const file = path.join(dir, 'inventario.txt');
    fs.writeFileSync(file, 'Inventario de prueba');
    await verifyAdmissionRecovery(file);
    await verifyAdmissionRecovery(file, open);
    assert.equal(grants, 2, 'reintentar un mensaje admitido no vuelve a conceder acceso');
    await verifyConcurrentAdmission(file);
    assert.equal(grants, 3, 'los envíos simultáneos del mismo mensaje conceden acceso una sola vez');
    console.log(
      '[PASS] Un mensaje admitido recupera el título, el contexto y la condición del expediente al reintentar, incluso tras reabrir.',
    );
    const reply = { session_id: parent.id, panel_id: panel.id, response: { choice: 'PDF' } };
    await assert.rejects(runtime.handlers.agent_message_send({ session_id: parent.id, content: 'otro', request_id: 'panel-reply:format' }), /reservado/);
    await assert.rejects(runtime.handlers.agent_panel_reply(reply), /interrumpió/);
    assert.equal(panel.delivery_pending, true);
    await runtime.shutdown();
    await open();
    const result = await runtime.handlers.agent_panel_reply(reply);
    assert.equal(result.panel.delivery_pending, false);
    await until(async () => !(await runtime.handlers.agent_turn_status({ session_id: parent.id })).running);
    const transcript = await messages(parent.id);
    assert.equal(transcript.messages.filter(({ content }) => content === '[panel:format] Opción elegida: PDF').length, 1);
    console.log('[PASS] Una respuesta de panel se entrega una sola vez aunque se pierda su confirmación y se reinicie.');
    await verifyDuringGeneration(faux, fauxAssistantMessage, true);
    await verifyDuringGeneration(faux, fauxAssistantMessage, false);
    console.log('[PASS] Una indicación inmediata interrumpe el borrador y conserva el encargo; un envío en cola espera.');
  } finally {
    await tasks.stop();
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
