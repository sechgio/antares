'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const runtime = require('../electron/agent-runtime');
const { conversation, ctx } = require('../electron/agent-shared');
const { classify } = require('../electron/agent-attention');
const { until } = require('./helpers/agent-test-timing');

test('elige la máxima urgencia sin confundir preposiciones, agradecimientos ni palabras parecidas', () => {
  for (const s of [
    'ok',
    'Gracias',
    'thanks',
    'El NIS es 234',
    'Para el lunes',
    'Lo necesito para hoy',
    'paraguas',
    'unstopppable',
    'No pares',
    'Estamos en espera',
    'No te detengas',
    'Do not stop',
  ])
    assert.equal(classify(s), 'L0', s);
  for (const s of [
    'Además revisa B',
    'También agrega X',
    'ojo con la fecha',
    'en vez de azul usa rojo',
    'usa X',
    'Also use CSV',
    'Use A instead of B',
    'Please include this',
    'No uses el original',
    'Please never overwrite',
    '¡Siempre conserva la copia!',
  ])
    assert.equal(classify(s), 'L1', s);
  for (const s of [
    'para',
    'para, se acabó',
    'Por favor para, ya no hace falta',
    'Usa la copia, pero para. Lo reviso primero.',
    '¡detente!',
    'cancela ahora',
    'Stop',
    'no lo hagas',
    'espera',
    'ok, stop now',
    'además, cancela',
    'wait',
    'do not do it',
    'Detén el proceso',
    'Ojo no lo hagas',
    'También detente',
    'No continúes',
    'Also stop',
    'ok espera',
    'Deja de enviar correos',
  ])
    assert.equal(classify(s), 'L2', s);
});

test('cambia Excel por CSV durante el encargo, actualiza el plan y relee la entrega', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'method-')));
  const file = path.join(dir, 'ventas.csv');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const names = ['task_plan', 'fs_write', 'fs_read'];
  const { backendSchema } = require('./helpers/agent-tool-schema');
  const calls = [];
  const dispatch = async (method, args) => {
    if (method === 'agent_internal_tools') return { tools: names.map(name => ({
      name, kind: 'backend', gated: name === 'fs_write', replay_safe: name === 'fs_read',
      module: name === 'task_plan' ? 'plan' : 'computer', inputSchema: backendSchema(name),
    })) };
    if (method === 'agent_internal_approval_ensure' && names.includes(args.method))
      return { approval: { ...args, id: 'manual-' + args.call_id, status: 'approved', source: 'manual' } };
    if (method !== 'agent_internal_dispatch') return bridge(method, args);
    const { name, params } = args;
    calls.push(name);
    if (name === 'task_plan') {
      const result = require('node:child_process').execFileSync('uv',
        ['run', '--locked', '--extra', 'dev', 'python', '-c',
          'import json,sys;from backend.core.agent.task_plan import update;print(json.dumps(update(json.load(sys.stdin))))'],
        { windowsHide: true, input: JSON.stringify(params), encoding: 'utf8' });
      if (calls.length === 1) {
        started.resolve();
        await pending.promise;
      }
      return { result };
    }
    assert.equal(params.path, 'ventas.csv');
    if (name === 'fs_write') fs.writeFileSync(file, params.content);
    const sha256 = require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return { result: JSON.stringify(name === 'fs_write' ? { saved_path: file } : { path: file, criterion: 'file_content', sha256 }) };
  };
  const { faux, send, session, answer, fauxToolCall, idle } = await fixture(t, 0, dispatch);
  await runtime.handlers.agent_tools_set({ session_id: session.id, names });
  const use = (name, args) => answer([fauxToolCall(name, args)], { stopReason: 'toolUse' });
  const change = { goal: 'Entregar CSV', updates: [{ id: 'out', title: 'Crear ventas.csv' }] };
  let input;
  faux.setResponses([
    use('task_plan', { goal: 'Entregar Excel', steps: [{ id: 'out', title: 'Crear Excel', status: 'in_progress' }] }),
    context => { input = context; return use('task_plan', change); },
    use('fs_write', { path: 'ventas.csv', content: 'Zona,Total\nLima,15\n' }),
    use('fs_read', { path: 'ventas.csv', verify_content: true }),
    use('task_plan', { updates: [{ id: 'out', status: 'done', evidence: 'Leí el CSV con Lima,15' }] }),
    answer('Guardé y comprobé ventas.csv.'),
  ]);
  await send('Genera un Excel con los totales de ventas', 'original');
  try {
    await Promise.race([started.promise, idle()]);
    assert.deepEqual(calls, ['task_plan'], 'el plan inicial debe llegar al backend antes de corregirlo');
    await send('Mejor en CSV', 'revision', 'steer');
  } finally {
    pending.resolve();
  }
  await idle();
  const result = await runtime.handlers.agent_messages_list({ session_id: session.id });
  assert.deepEqual(calls, ['task_plan', 'task_plan', 'fs_write', 'fs_read', 'task_plan']);
  assert.equal(result.plan.goal, 'Entregar CSV');
  assert.equal(result.plan.steps[0].status, 'done');
  assert.equal(result.messages.at(-1).outcome, 'exito');
  assert.equal(fs.readFileSync(file, 'utf8'), 'Zona,Total\nLima,15\n');
  assert.match(JSON.stringify(input.messages.at(-1)), /fórmulas/);
  assert.match(result.messages.map(m => m.content).join(' '), /CSV.*fórmulas/);
});

async function bridge(method, params) {
  if (method === 'agent_internal_approval_ensure' && params.method === 'sessions_search')
    return require('./helpers/manual-approval')(params);
  if (method === 'agent_internal_file_info') return { files: [{ exists: false }] };
  if (method === 'agent_internal_tools') return { tools: [] };
  if (method === 'agent_internal_provider') return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
  if (method === 'agent_internal_effects') return { dispatches: [] };
  if (method === 'agent_internal_approvals_pending') return { approvals: [] };
  if (method === 'agent_internal_memory_context') return { context: '' };
  if (method === 'agent_internal_mentions') return { modules: [], unknown: [], ambiguous: [], context: '' };
  if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
  if (method === 'agent_internal_activity') return { attention: {} };
  return require('./helpers/session-cleanup')(method);
}

async function fixture(t, batchWindowMs, dispatch = bridge) {
  const { fauxProvider, fauxAssistantMessage: answer, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { MemoryStorage } = await import('@earendil-works/pi-durable/storage/memory');
  const faux = fauxProvider({ models: [{ id: 'faux-1', contextWindow: 32000, maxTokens: 2048 }] });
  faux.models[0].workingWindow = 32000;
  runtime._internal._providerOverrides.set('faux', faux.provider);
  await runtime.open({ storage: new MemoryStorage(), bridge: dispatch, skipImport: true, batchWindowMs });
  t.after(() => runtime.shutdown());
  await require('../electron/agent-tasks').stop();
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  const conv = await conversation(session.id);
  const send = (content, request_id, delivery) =>
    runtime.handlers.agent_message_send({ session_id: session.id, content, request_id, delivery });
  const messages = async () => (await runtime.handlers.agent_messages_list({ session_id: session.id })).messages;
  return { faux, answer, send, messages, idle: () => conv.waitForIdle(ctx()), conv, fauxToolCall, session };
}

async function checkPrefix(t, requests) {
  const { getCurrentSystemPrompt, getCurrentTools } = await import('@earendil-works/pi-ai/utils/transcript');
  const events = [];
  t.mock.method(require('../electron/app-log'), 'appendLogEvent', (_level, name, data) => {
    if (name === 'agent.cache_prefix') events.push(data.break);
  });
  const stream = (_model, input, options) => ({ result: () => options.onPayload(input) });
  const api = require('../electron/agent-cache-telemetry').withCacheTelemetry({ stream, streamSimple: stream });
  const sessionId = t.name;
  for (const { messages } of requests) {
    const payload = {
      system: getCurrentSystemPrompt(messages),
      tools: getCurrentTools(messages),
      messages: messages.filter((m) => m.role !== 'system'),
    };
    await api.streamSimple({}, payload, { sessionId, cacheRetention: 'long' }).result();
  }
  assert.equal(events.length, 2);
  assert.ok(!events.includes('system') && !events.includes('tools'), JSON.stringify(events));
}

test('una revocación concurrente y una lectura fallida excluyen el Libro privado', async (t) => {
  const { faux, answer } = await fixture(t, 0);
  const { shared, requireSession } = require('../electron/agent-shared');
  const { profile } = await runtime.handlers.agent_profile_save({
    name: 'Privado',
    instructions: 'Revisa',
    memory_scope: 'own',
    tools: null,
  });
  const { session } = await runtime.handlers.agent_session_create({
    provider: 'faux',
    model: 'faux-1',
    profile_id: profile.id,
  });
  faux.setResponses([answer('Entendido')]);
  await runtime.handlers.agent_message_send({ session_id: session.id, content: 'Nunca uses PruebaVioleta' });
  await (await conversation(session.id)).waitForIdle(ctx());
  const state = runtime._internal.state();
  const scope = (value) =>
    state.harness.commit(async (tx) => {
      (await tx.doc(state.ProfilesDoc)).profiles[profile.id].memory_scope = value;
    }, ctx());
  let mode = 'normal';
  t.mock.method(shared.deps, 'bridge', async (method, params) => {
    if (method === 'agent_internal_memory_context') {
      if (mode === 'fault') throw new Error('lectura fallida');
      if (mode === 'revoke') await scope('none');
    }
    return bridge(method, params);
  });
  const prepare = async () =>
    JSON.stringify(
      (
        await require('../electron/agent-memory-context').prepareTurnRequest(
          [{ role: 'user', content: 'sigue', timestamp: 34 }],
          await requireSession(session.id),
          profile,
          ctx(),
        )
      ).messages,
    );
  assert.match(await prepare(), /PruebaVioleta/);
  mode = 'revoke';
  assert.doesNotMatch(await prepare(), /PruebaVioleta/);
  await scope('own');
  mode = 'fault';
  assert.doesNotMatch(await prepare(), /PruebaVioleta/);
  mode = 'normal';
  assert.match(await prepare(), /PruebaVioleta/);
});

test('una continuación no reenvía el prefijo después de retirar memoria', async (t) => {
  const { faux, answer, send, idle, messages } = await fixture(t, 0);
  let revision = 1;
  t.mock.method(require('../electron/agent-shared').shared.deps, 'bridge', async (method, params) => {
    if (method === 'agent_internal_memory_context') return { context: 'Dato reservado', revision };
    if (method === 'agent_internal_memory_revision') return { revision };
    return bridge(method, params);
  });
  let calls = 0;
  faux.setResponses([
    () => {
      calls++;
      revision++;
      return answer('Respuesta previa', { stopReason: 'length' });
    },
    () => {
      calls++;
      return answer('final');
    },
  ]);
  await send('Responde', 'memory-test');
  await idle();
  assert.equal(calls, 1);
  assert.match(JSON.stringify(await messages()), /Respuesta previa/);
});

test('Pi compacta antes de reanudar una respuesta al borde del contexto', async (t) => {
  const { conv, answer, faux, send, idle, messages } = await fixture(t, 0);
  await conv.configure({ tools: [], instructions: null }, ctx());
  await runtime._internal.state().harness.commit(async (tx) => {
    for (let i = 0; i < 16; i++) {
      await tx.appendEntry(conv.id, {
        kind: 'pi.user',
        model: [{ role: 'user', content: 'Registro ' + i + 'x'.repeat(2000), timestamp: 2 * i + 1 }],
      });
      await tx.appendEntry(conv.id, {
        kind: 'pi.assistant',
        model: [{ ...answer('a'.repeat(2000)), timestamp: 2 * i + 2 }],
      });
    }
  }, ctx());
  const calls = [];
  function reply(input) {
    const text = JSON.stringify(input);
    if (!calls.length) {
      calls.push('inicio');
      return answer('Inicio', { stopReason: 'length' });
    }
    if (text.includes('Continúa exactamente')) {
      calls.push('continuación');
      return answer(' final');
    }
    calls.push('compactación');
    return answer(
      text.includes('memory_journal') ? '{"entries":[]}' : '## Encargo actual\nSe revisaron los registros.',
    );
  }
  faux.setResponses(Array(8).fill(reply));
  await send('Redacta el informe', 'informe');
  await idle();
  assert.equal(calls[1], 'compactación', JSON.stringify(calls));
  assert.equal(calls.at(-1), 'continuación', JSON.stringify(calls));
  assert.ok((await messages()).some((m) => m.content === 'Inicio final'));
});

test('el delegado compacta al 60 % con su prefijo y sin escribir memoria privada', async (t) => {
  const { faux, answer, session } = await fixture(t, 0);
  const tasks = require('../electron/agent-tasks');
  const { requireSession } = require('../electron/agent-shared');
  const { profile } = await runtime.handlers.agent_profile_save({
    name: 'Analista',
    instructions: 'Analiza',
    tools: null,
  });
  const child = await tasks.delegate(
    profile,
    { task: 'Revisar registros', done_when: 'Informe con evidencia' },
    session.id,
    { taskId: 'check-delegate', agent: async () => ({ tools: [] }) },
    {},
  );
  const conv = await conversation(child.session_id);
  const state = runtime._internal.state();
  await conv.configure({ tools: [], instructions: null }, ctx());
  await state.harness.commit(async (tx) => {
    for (let i = 0; i < 16; i++) {
      await tx.appendEntry(conv.id, {
        kind: 'pi.user',
        model: [{ role: 'user', content: 'Registro ' + i + 'x'.repeat(2000), timestamp: 2 * i + 1 }],
      });
      await tx.appendEntry(conv.id, {
        kind: 'pi.assistant',
        model: [{ ...answer('a'.repeat(2000)), timestamp: 2 * i + 2 }],
      });
    }
  }, ctx());
  const calls = [];
  const result = {
    summary: 'Se revisaron registros.',
    ledger_updates: { rules_add: [], rules_remove: [], questions_add: ['¿Privada?'], questions_resolve: [] },
    brief_updates: { decided: [], explored: [] },
    memory_writes: [{ title: 'Privada', content: 'Revisar registros' }],
  };
  faux.setResponses(
    ['Terminado', JSON.stringify(result)].map((text) => (input, options) => {
      calls.push({ input, options });
      return answer(text);
    }),
  );
  await tasks.startChild(await requireSession(child.session_id));
  await conv.waitForIdle(ctx());
  await until(() => state.harness.commit((tx) => tx.latestHeadMarker(conv.id), ctx()), 4000);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].input.messages.slice(0, -1), calls[0].input.messages);
  assert.equal(calls[1].options.delegated, true);
  assert.doesNotMatch(JSON.stringify((await state.harness.snapshot(state.WorkDoc, ctx())) ?? {}), /Privada/);
});

test('los dos reintentos de verificación son privados y el tercero devuelve el fallo al padre', async (t) => {
  const { faux, answer, session, idle, messages } = await fixture(t, 0);
  const tasks = require('../electron/agent-tasks');
  const { requireSession } = require('../electron/agent-shared');
  const { collectDelegations } = require('../electron/agent-delegation-delivery');
  const { profile } = await runtime.handlers.agent_profile_save({
    name: 'Verificador',
    instructions: 'Genera',
    tools: null,
  });
  const child = await tasks.delegate(
    profile,
    { task: 'Genera el informe', done_when: 'Informe con evidencia' },
    session.id,
    { taskId: 'repair-test', agent: async () => ({ tools: [] }) },
    {},
  );
  const id = child.session_id;
  const calls = [];
  faux.setResponses(
    ['Creé ausente.csv', 'Ya quedó', 'Terminé', 'Entendido'].map((s) => (input) => {
      calls.push(JSON.stringify(input));
      return answer(s);
    }),
  );
  await tasks.startChild(await requireSession(id));
  const conv = await conversation(id);
  for (let n = 1; n <= 3; n++) {
    await conv.waitForIdle(ctx());
    await collectDelegations(runtime._internal.state(), id);
    if (n < 3) {
      assert.equal((await messages()).length, 0);
      assert.equal((await requireSession(id)).delegation.artifact_review?.attempts, n);
    }
  }
  await idle();
  assert.equal(calls.length, 4);
  for (const call of calls.slice(1, 3)) assert.match(call, /Verificación local.*ausente.csv.*no existe/);
  assert.match(calls[3], /verificación fallida.*ausente.csv.*no existe/);
  assert.equal((await requireSession(id)).delegation.completion.outcome, 'failed');
});

test('tres mensajes admitidos en dos segundos comparten respuesta y conservan recibos y orden', async (t) => {
  const { faux, answer, send, idle, messages, conv, session } = await fixture(t, 2000);
  const calls = [];
  faux.setResponses([
    (input) => {
      calls.push(input);
      return answer('Listo');
    },
  ]);
  const start = Date.now();
  await send('Primero', '1');
  await delay(100);
  await send('Segundo', '2', 'steer');
  await send('Tercero', '3', 'steer');
  await idle();
  assert.ok(Date.now() - start >= 2090);
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls), /Primero.*Segundo.*Tercero/);
  assert.ok((await messages()).some((m) => m.notice && /3 mensajes agrupados/.test(m.content)));
  const receipts = await Promise.all(
    ['1', '2', '3'].map((id) => conv.commit((tx) => tx.submissionByRequest(conv.id, id), ctx())),
  );
  assert.ok(receipts.every((s) => s.status === 'done' && s.answer === receipts[0].answer));
  const assignment = await require('../electron/agent-work-context').delegationAssignment(session, false);
  assert.match(assignment.origin, /Primero.*Segundo.*Tercero/s);
  assert.ok((await send('Tercero', '3')).duplicate);
});

test('un cambio a solo simulación bloquea la acción que aún no se ha despachado', async t => {
  await fixture(t, 0);
  const { beforeTool } = require('../electron/agent-attention');
  const call = { name: 'fs_write', arguments: { path: 'venta.txt' } };
  const item = { mode: 'steer', content: 'Mejor simula el cambio sin modificar nada' };
  const api = { snapshot: async () => ({ items: [item] }) };
  const decision = await beforeTool(call, api, {}, () => assert.fail('escritura despachada'));
  assert.match(decision.block, /planificar/);
  item.mode = 'followUp';
  assert.equal(await beforeTool(call, api, {}, () => 'normal'), 'normal');
});

test('L2 aborta la herramienta activa y Pi recibe la orden sin repetir el efecto', { timeout: 10000 }, async (t) => {
  const { faux, answer, send, idle, messages, fauxToolCall } = await fixture(t, 0);
  const attention = require('../electron/agent-attention');
  const hook = attention.beforeTool;
  const entered = Promise.withResolvers();
  const intercepted = t.mock.method(attention, 'beforeTool', async (call, api, context, execute) => {
    entered.resolve(api.signal);
    await new Promise((resolve) => api.signal.addEventListener('abort', resolve, { once: true }));
    return hook(call, api, context, execute);
  });
  faux.setResponses([
    answer([fauxToolCall('sessions_search', { query: 'demo' })], { stopReason: 'toolUse' }),
    answer('Detenido'),
  ]);
  await send('Busca demo', '1');
  const signal = await entered.promise;
  await send('Detente', '2');
  await idle();
  assert.ok(signal.aborted);
  assert.equal(intercepted.mock.callCount(), 1);
  assert.equal((await messages()).at(-1).content, 'Detenido');
});

test('L2 guarda el borrador que ya se mostró y descarta la herramienta interrumpida', async () => {
  const { steerableStream, interruptGeneration } = require('../electron/agent-generation-steering');
  const draft = {
    content: [
      { type: 'text', text: 'Borrador' },
      { type: 'toolCall', name: 'fs_write', arguments: {} },
    ],
  };
  const stream = steerableStream(
    {},
    { signal: new AbortController().signal },
    { conversationId: 'prueba', pendingSteer: async () => false },
    (signal) => ({
      async *[Symbol.asyncIterator]() {
        yield { partial: draft };
        assert.equal(signal.signal.aborted, true);
        throw new Error('cancelado');
      },
    }),
  );
  for await (const event of stream) if (event.partial) interruptGeneration('prueba');
  const result = await stream.result();
  assert.equal(result.antaresSuperseded, true);
  assert.deepEqual(result.content, [draft.content[0]]);
});

test('una continuación incorpora la aclaración en el próximo envío y liquida el recibo una vez', async (t) => {
  const { faux, answer, send, idle, conv, messages } = await fixture(t, 0);
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers();
  const calls = [];
  faux.setResponses([
    async (input) => {
      calls.push(input);
      started.resolve();
      await gate.promise;
      return answer('Antes', { stopReason: 'length' });
    },
    (input) => {
      calls.push(input);
      return answer(' y después');
    },
    answer('Duplicado'),
  ]);
  await send('Prepara el informe', '1');
  await started.promise;
  await send('Además incluye OrquideaVioleta', '2', 'steer');
  gate.resolve();
  await idle();
  assert.match(
    JSON.stringify(calls[1].messages.slice(calls[0].messages.length)),
    /Contexto de Antares.*OrquideaVioleta/,
  );
  await checkPrefix(t, calls);
  assert.deepEqual(
    (await messages()).filter((m) => m.role === 'assistant').map((m) => m.content),
    ['Antes y después'],
  );
  const receipts = await Promise.all(
    ['1', '2'].map((id) => conv.commit((tx) => tx.submissionByRequest(conv.id, id), ctx())),
  );
  assert.ok(receipts.every((r) => r.status === 'done' && r.answer === receipts[0].answer));
});

test('una herramienta ya ejecutada no vuelve a correr al reanudar con otro id', async (t) => {
  const { faux, answer, send, idle, messages, fauxToolCall } = await fixture(t, 0);
  const call = (id) => fauxToolCall('sessions_search', { query: 'dato' }, { id });
  faux.setResponses([
    answer([call('a')], { stopReason: 'toolUse' }),
    answer('Parcial', { stopReason: 'length' }),
    answer([call('b')], { stopReason: 'toolUse' }),
    answer('Concluido'),
  ]);
  await send('Busca dato', '1');
  await idle();
  const results = (await messages()).filter((m) => m.role === 'tool_result');
  assert.equal(results.length, 1);
  assert.equal(JSON.parse(results[0].content).searched_sessions, 0);
});

test('length se completa en una sola respuesta de Pi sin cambiar el prefijo', async (t) => {
  const { faux, answer, send, idle, messages, session } = await fixture(t, 0);
  const calls = [];
  faux.setResponses(
    ['parte uno', 'uno y dos'].map((s, i) => (input, options) => {
      calls.push({ input, options });
      return answer(s, { stopReason: i ? 'stop' : 'length' });
    }),
  );
  await send('Redacta', '1');
  await idle();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].input.messages.slice(0, -2), calls[0].input.messages);
  assert.equal(calls[1].options.sessionId, calls[0].options.sessionId);
  assert.equal(calls[1].options.cacheRetention, calls[0].options.cacheRetention);
  await checkPrefix(
    t,
    calls.map((c) => c.input),
  );
  assert.deepEqual(
    (await messages()).filter((m) => m.role === 'assistant').map((m) => m.content),
    ['parte uno y dos'],
  );
  const { usage } = await runtime.handlers.agent_messages_list({ session_id: session.id });
  assert.ok(usage.context > 0 && usage.context < usage.prompt + usage.output, JSON.stringify(usage));
  let previous;
  faux.setResponses([
    (input) => {
      previous = input.messages.findLast((m) => m.role === 'assistant');
      return answer('Listo');
    },
  ]);
  await send('Revisa', '2');
  await idle();
  assert.equal(previous.usage.totalTokens, usage.context);
});

for (const [level, update] of [
  ['L0', 'gracias'],
  ['L1', 'Usa PDF en vez de Word'],
  ['L2', 'Detente'],
])
  test(level + ' controla la generación en curso', async (t) => {
    const { faux, answer, send, idle, messages, fauxToolCall } = await fixture(t, 0);
    const gate = Promise.withResolvers();
    let signal;
    let next;
    let initial;
    faux.setResponses([
      async (input, options) => {
        initial = input;
        signal = options.signal;
        await Promise.race([
          gate.promise,
          new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true })),
        ]);
        if (level === 'L1')
          return answer([fauxToolCall('sessions_search', { query: 'PDF' })], { stopReason: 'toolUse' });
        return answer('Primera parte');
      },
      (input) => {
        next = input;
        return answer('Respuesta nueva');
      },
    ]);
    await send('Prepara el informe', '1');
    await until(() => signal);
    await send(update, '2', level === 'L0' ? undefined : 'steer');
    assert.equal(signal.aborted, level === 'L2');
    gate.resolve();
    await idle();
    assert.ok(JSON.stringify(next).includes(update));
    if (level === 'L1') {
      await checkPrefix(t, [initial, next]);
      const blocks = next.messages.at(-1).content;
      assert.ok(blocks.some((b) => b.text?.startsWith('[Contexto de Antares]') && b.text.includes(update)));
      assert.ok(JSON.stringify(blocks).includes('Libro de estado'));
      assert.equal(next.messages.filter((m) => m.role === 'toolResult').length, 1);
      assert.ok(!next.messages.find((m) => m.role === 'toolResult').isError);
    }
    if (level === 'L0') assert.ok((await messages()).some((m) => m.content === 'Primera parte'));
  });
