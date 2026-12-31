'use strict';

const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runtime = require('../electron/agent-runtime');
const { shared, conversation, ctx } = require('../electron/agent-shared');
const { agentInstructions } = require('../electron/agent-prompts');
const { delegationsWith } = require('../electron/agent-delegation-lookup');

function checkDelegationNames() {
  const child = (id, name) => ({
    profile: { id, name },
    delegation: { parent_session_id: 'parent', status: 'done' },
  });
  const first = child('one', 'Tesorería');
  const second = child('two', 'Tesoreria');
  const map = { first, second, alias: child('three', 'one') };
  assert.throws(() => delegationsWith(map, 'parent', 'tesoreria'), /varios agentes/);
  assert.deepEqual(delegationsWith(map, 'parent', 'one'), [first]);
  assert.deepEqual(delegationsWith(map, 'parent', '@bot:two'), [second]);
  assert.deepEqual(delegationsWith(map, 'parent', '@bot:Tesorería'), []);
  assert.equal(delegationsWith({ first, other: child('one', 'Otro') }, 'parent', 'tesoreria').length, 2);
}

async function checkIdleChat(id) {
  const conv = await conversation(id);
  const notices = new EventEmitter();
  const originalNotify = shared.notify;
  shared.notify = (method, change) => notices.emit(change.session_id, method);
  try {
    await runtime.handlers.agent_messages_list({ session_id: id });
    const changed = once(notices, id, { signal: AbortSignal.timeout(3000) });
    await conv.submit({ type: 'write', entry: { kind: shared.NOTICE_KIND, data: { text: 'Aviso' } } }, ctx());
    assert.deepEqual(await changed, ['agent.changed']);
    assert.equal(shared.watchers.has(conv.id), false);
    const { messages } = await runtime.handlers.agent_messages_list({ session_id: id });
    assert.equal(messages.at(-1).content, 'Aviso');
  } finally {
    shared.notify = originalNotify;
  }
}

async function checkWatcherLifetime(conv) {
  const { ensureWatcher, withWatcher } = require('../electron/agent-projection');
  const deps = shared.deps;
  let opened = 0;
  const watchEvents = (...args) => {
    opened++;
    return deps.pi.watchEvents(...args);
  };
  shared.deps = { ...deps, pi: { ...deps.pi, watchEvents } };
  const hold = Promise.withResolvers();
  try {
    const first = withWatcher(conv.id, () => hold.promise);
    await assert.rejects(
      withWatcher(conv.id, async () => {
        throw new Error('Entrada rechazada');
      }),
      /Entrada rechazada/,
    );
    await new Promise(setImmediate);
    assert.equal(opened, 1, 'dos entradas simultáneas abren un solo observador');
    assert.equal(shared.watchers.has(conv.id), true, 'una entrada pendiente mantiene el observador');
    hold.resolve();
    await first;
    await new Promise(setImmediate);
    assert.equal(shared.watchers.has(conv.id), false, 'al terminar ambas entradas se cierra el observador');
    await ensureWatcher({ id: shared.convToSession.get(conv.id), conversationId: conv.id });
    await new Promise(setImmediate);
    assert.equal(shared.watchers.has(conv.id), false, 'una tarea descartada antes del envío no retiene el historial');
  } finally {
    hold.resolve();
    shared.deps = deps;
  }
}

async function checkRevisionReads(ids) {
  const { prepareTurnRequest } = require('../electron/agent-memory-context');
  const original = shared.deps.bridge;
  const first = Promise.withResolvers();
  const started = Promise.withResolvers();
  const thirdContext = Promise.withResolvers();
  const contexts = [];
  let revisions = 0;
  shared.deps.bridge = async (method, params) => {
    if (method === 'agent_internal_memory_context') {
      contexts.push(params.session_id);
      if (contexts.length === 3) thirdContext.resolve();
      return { context: 'Dato de ' + params.session_id, revision: 1 };
    }
    if (method !== 'agent_internal_memory_revision') return original(method, params);
    revisions++;
    if (revisions > 1) return { revision: 2 };
    started.resolve();
    return first.promise;
  };
  const read = (id) => prepareTurnRequest([{ role: 'user', content: 'Hola' }], { id, conversationId: id }, null, {});
  try {
    const pair = Promise.all(ids.map(read));
    await Promise.race([started.promise, pair]);
    const later = read(ids[0]);
    await Promise.race([thirdContext.promise, later]);
    await new Promise(setImmediate);
    first.resolve({ revision: 1 });
    const results = await pair;
    const stale = await later;
    assert.equal(revisions, 3, 'solo se agrupan comprobaciones previas al envío y se revalida la nueva selección');
    for (const [index, result] of results.entries()) {
      assert.ok(JSON.stringify(result.messages).includes('Dato de ' + ids[index]));
      assert.ok(!JSON.stringify(result.messages).includes('Dato de ' + ids[1 - index]));
    }
    assert.equal(contexts.length, 4);
    assert.ok(
      !JSON.stringify(stale.messages).includes('Dato de'),
      'una comprobación tardía descarta la memoria revocada',
    );
  } finally {
    first.resolve({ revision: 1 });
    shared.deps.bridge = original;
  }
}

async function main() {
  checkDelegationNames();
  const { fauxProvider, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const tasks = require('../electron/agent-tasks');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-bot-collaboration-'));
  const bridge = async (method) => {
    if (method === 'agent_internal_tools') return { tools: [] };
    if (method === 'agent_internal_provider')
      return {
        style: 'openai_chat',
        base_url: 'http://unused',
        api_key: 'test',
      };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    if (method === 'agent_internal_memory_context') return { context: '' };
    if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [], context: '' };
    if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
    if (method === 'agent_internal_activity') return { attention: {} };
    if (method.startsWith('agent_internal_memory_')) return {};
    return require('./helpers/session-cleanup')(method);
  };
  const faux = fauxProvider({ models: [{ id: 'faux-1' }, { id: 'faux-2' }] });
  runtime._internal._providerOverrides.set('faux', faux.provider);
  faux.setResponses(
    Array.from({ length: 10 }, () => (context) => {
      const last = (context.messages || []).filter((message) => message.role === 'user').at(-1);
      const text =
        typeof last?.content === 'string'
          ? last.content
          : (last?.content || []).map((block) => block.text || '').join('');
      return fauxAssistantMessage(text.startsWith(shared.CHECK_MARKER) ? '' : 'El presupuesto queda en 1200 soles');
    }),
  );
  await runtime.open({
    dir,
    storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
    bridge,
    skipImport: true,
  });
  try {
    const save = (params) =>
      runtime.handlers.agent_profile_save({
        instructions: 'Ayuda',
        tools: null,
        starter: '',
        description: '',
        ...params,
      });
    const personal = (await runtime.handlers.agent_profiles_list()).profiles.find((item) => item.primary);
    assert.equal(personal?.name, 'Asistente personal');
    const remove = (id) => runtime.handlers.agent_profile_delete({ id });
    await assert.rejects(remove(personal.id), /no se puede borrar/);
    await assert.rejects(save({ ...personal, primary: false }), /otro Bot/);
    const instructions = 'x'.repeat(16_000);
    const model = { provider: 'faux', model: 'faux-2' };
    const { profile: custom } = await save({ name: 'Especialista', instructions, model });
    assert.equal(custom.instructions, instructions);
    await assert.rejects(save({ ...custom, instructions: instructions + 'x' }), /16000/);
    const create = (override) => runtime.handlers.agent_session_create({ provider: 'workspace', profile_id: custom.id, ...override });
    const { session: own } = await create();
    assert.equal(own.model, 'faux-2');
    const { session: changed } = await runtime.handlers.agent_session_model_set({ id: own.id, provider: 'faux', model: 'faux-1' });
    assert.equal(changed.model, 'faux-1');
    assert.equal((await create()).session.model, 'faux-2');
    assert.equal((await create({ provider: 'faux', model: 'faux-1' })).session.model, 'faux-1');
    const { profile: finance } = await save({
      name: 'Finanzas',
      primary: true,
    });
    const { profile: planner } = await save({ name: 'Planificador' });
    assert.equal(finance.primary, true);
    assert.match(
      agentInstructions(finance),
      /Bot principal del usuario/,
      'el Bot principal recibe la guía de coordinación',
    );
    assert.doesNotMatch(agentInstructions(planner), /Bot principal/);

    const { profile: promoted } = await save({
      id: planner.id,
      name: 'Planificador',
      primary: true,
    });
    const listed = (await runtime.handlers.agent_profiles_list()).profiles;
    assert.equal(promoted.primary, true);
    await assert.rejects(remove(personal.id), /no se puede borrar/);
    await assert.rejects(remove(promoted.id), /no se puede borrar/);
    assert.equal(listed.filter((profile) => profile.primary).length, 1, 'solo un Bot es el principal');
    assert.equal(listed.find((profile) => profile.id === finance.id).primary, undefined);
    await assert.rejects(save({ name: 'Raro', share_chats: 'sí' }), /pueden leer/);

    const { session: financeChat } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      profile_id: finance.id,
    });
    const chat = { session_id: financeChat.id };
    const conv = await conversation(financeChat.id);
    await Promise.all([runtime.handlers.agent_messages_list(chat), runtime.handlers.agent_turn_status(chat)]);
    assert.equal(shared.watchers.has(conv.id), false, 'consultar un chat en reposo no retiene su historial');
    await checkWatcherLifetime(conv);
    await runtime.handlers.agent_message_send({
      session_id: financeChat.id,
      content: '¿Cuánto hay para el viaje?',
      request_id: 'c1',
    });
    await (await conversation(financeChat.id)).waitForIdle(ctx());
    const status = await runtime.handlers.agent_turn_status({ session_id: financeChat.id });
    assert.equal(status.running, false);
    await new Promise(setImmediate);
    assert.equal(shared.watchers.has(conv.id), false, 'al terminar el turno se libera el historial');
    assert.equal(shared.live.get(conv.id).entries, undefined, 'el estado del turno no guarda otra copia del historial');
    const { session: other } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      profile_id: finance.id,
    });
    await runtime.handlers.agent_message_send({ session_id: other.id, content: 'Segundo hilo', request_id: 'c2' });
    await (await conversation(other.id)).waitForIdle(ctx());
    await runtime.handlers.agent_message_send({ session_id: other.id, content: 'Continuar', request_id: 'c3' });
    await (await conversation(other.id)).waitForIdle(ctx());
    const continued = await runtime.handlers.agent_messages_list({ session_id: other.id });
    assert.equal(continued.messages.filter((item) => item.role === 'assistant').length, 2);
    await checkRevisionReads([financeChat.id, other.id]);
    const activity = await runtime.handlers.agent_sessions_list({ include_profile_activity: true });
    assert.equal(activity.sessions.filter((chat) => chat.last_reply?.at > 0).length, 2);
    const state = runtime._internal.state();
    await state.harness.commit(async (tx) => {
      (await tx.doc(state.SessionsDoc)).sessions[other.id].incognito_periods = [[0, Date.now()]];
    }, state.ctx);
    const afterPrivate = await runtime.handlers.agent_sessions_list({ include_profile_activity: true });
    assert.equal(afterPrivate.sessions.find((chat) => chat.id === other.id).last_reply, undefined);
    await runtime.handlers.agent_session_delete({ id: other.id });
    const { session: plannerChat } = await runtime.handlers.agent_session_create({
      provider: 'faux',
      model: 'faux-1',
      profile_id: planner.id,
    });
    await checkIdleChat(plannerChat.id);

    await assert.rejects(
      tasks.readTranscript({ agent: 'Finanzas' }, plannerChat.id),
      /no comparte sus conversaciones/,
      'sin permiso en la ficha no se lee el chat de otro Bot',
    );
    await save({ id: finance.id, name: 'Finanzas', share_chats: true });
    await save({ name: 'Finánzas' });
    await assert.rejects(tasks.readTranscript({ agent: 'finanzas' }, plannerChat.id), /varios agentes/);
    const read = await tasks.readTranscript({ agent: `@bot:${finance.id}` }, plannerChat.id);
    assert.equal(read.shared_chat, true);
    assert.equal(read.agent, 'Finanzas');
    assert.deepEqual(read.messages, [
      'Usuario: ¿Cuánto hay para el viaje?',
      'Finanzas: El presupuesto queda en 1200 soles',
    ]);

    await state.harness.commit(async (tx) => {
      (await tx.doc(state.SessionsDoc)).sessions[financeChat.id].incognito_periods = [[Date.now()]];
    }, state.ctx);
    await assert.rejects(
      tasks.readTranscript({ agent: finance.id }, plannerChat.id),
      /no tiene conversaciones propias/,
      'una conversación que pasó por incógnito nunca se comparte',
    );

    console.log(
      '[PASS] colaboración entre Bots: Bot principal único con guía propia y lectura de chats solo con permiso y sin incógnito.',
    );
  } finally {
    await tasks.stop();
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
