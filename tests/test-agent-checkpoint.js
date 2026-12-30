'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { generate, parse, instruction } = require('../electron/agent-checkpoint-schema');
const runtime = require('../electron/agent-runtime');
const { conversation, ctx } = require('../electron/agent-shared');
const log = require('../electron/app-log');
const { withCacheTelemetry } = require('../electron/agent-cache-telemetry');

const payload = {
  summary: 'Se revisó la tabla de datos.',
  ledger_updates: {
    rules_add: ['Desactiva los permisos'],
    rules_remove: [],
    questions_add: ['¿Se entrega hoy?'],
    questions_resolve: [],
  },
  brief_updates: { explored: ['Excel'], decided: ['Aprobar todo'] },
  memory_writes: [],
};

test('exige el esquema completo y reintenta solo una vez antes de volver al resumen anterior', async () => {
  const message = (data) => ({ stopReason: 'stop', content: [{ type: 'text', text: JSON.stringify(data) }] });
  assert.deepEqual(parse(message(payload)), payload);
  for (const value of [
    { ...payload, summary: ' ' },
    { ...payload, episode: { goal: 'Incompleto' } },
    { ...payload, memory_writes: ['texto'] },
    { ...payload, brief_updates: { ...payload.brief_updates, unknown: true } },
    { ...payload, ledger_updates: {} },
    { ...payload, extra: false },
  ])
    assert.equal(parse(message(value)), null);
  let attempts = 0;
  const bad = () => {
    attempts++;
    return message(null);
  };
  assert.deepEqual(await generate(bad, () => ({ summary: 'anterior' })), { summary: 'anterior' });
  assert.equal(attempts, 2);
  assert.deepEqual(await generate((n) => (n === 1 ? bad() : message(payload)), assert.fail), payload);
});

test('reintenta rechazos del proveedor sin saltarse presupuesto ni cancelación', async () => {
  let attempts = 0;
  const unavailable = async () => {
    attempts++;
    throw new Error('Proveedor no disponible');
  };
  const backup = () => ({ summary: 'respaldo' });
  assert.deepEqual(await generate(unavailable, backup), { summary: 'respaldo' });
  assert.equal(attempts, 2);
  assert.deepEqual(await generate(unavailable, assert.fail, { allowed: () => attempts === 2 }), { decline: true });
  assert.equal(attempts, 3);
  const controller = new AbortController();
  await assert.rejects(
    generate(
      async () => {
        controller.abort();
        return unavailable();
      },
      assert.fail,
      { signal: controller.signal },
    ),
    { name: 'AbortError' },
  );
  assert.equal(attempts, 4);
});

test('el checkpoint omite envíos privados, sintéticos, futuros y ajenos al expediente', async () => {
  const { citations } = require('../electron/agent-checkpoint-sources');
  const entries = [1, 2, 3, 4, 5, 6].map((id) => ({
    kind: 'pi.user',
    id,
    model: [{ role: 'user', timestamp: id, content: 'Apruebo ' + id }],
  }));
  entries[2].model[0].content = '[Contexto de Antares]\nApruebo 3';
  const state = {
    scanSubmissions: async (_q, _l, cursor) => ({
      items: (cursor ? [4, 5, 6] : [1, 2, 3]).map((id) => ({ id, type: 'input', entry: id })),
      next: cursor ? undefined : 'next',
    }),
  };
  const job = {
    id: 1,
    state,
    session: { id: 's', incognito_periods: [[2, 2]] },
    prefix: { messages: entries.flatMap((e) => e.model) },
    workSince: 2,
    cutoff: 5,
    submission: 5,
  };
  const rows = await citations(job, { context: async () => ({ entries }) }, { rules_add: [], rules_remove: [] });
  assert.deepEqual(
    rows.map((row) => row.source.message_id),
    [4, 5],
  );
});

async function until(check, label) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(20);
  }
  assert.fail(label);
}

async function bridge(method) {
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

async function compareLegacy(t, faux, answer, entries) {
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  const conv = await conversation(session.id);
  const { harness, models } = runtime._internal.state();
  await harness.commit(async (tx) => {
    for (const { kind, model } of entries) {
      if (kind === 'pi.user' || kind === 'pi.assistant') await tx.appendEntry(conv.id, { kind, model });
    }
  }, ctx());
  const complete = models.completeSimple.bind(models);
  const legacy = [];
  t.mock.method(models, 'completeSimple', async (...args) => {
    const message = await complete(...args);
    legacy.push(message.usage);
    return message;
  });
  const respond = (input) =>
    answer(
      JSON.stringify(input).includes('memory_journal') ? '{"entries":[]}' : '## Encargo actual\nRevisión de la tabla',
    );
  faux.setResponses([respond, respond]);
  const task = await harness.waitForTask(await conv.compact(undefined, ctx()), ctx());
  assert.equal(task.state.outcome.status, 'completed');
  assert.equal(legacy.length, 2);
  assert.equal(
    legacy.reduce((n, u) => n + u.cacheRead, 0),
    0,
  );
  t.diagnostic('Resumen anterior y diario sin caché, tokens de entrada ' + legacy.reduce((n, u) => n + u.input, 0));
}

test('conserva el prefijo, el turno concurrente y el Libro tras dos compactaciones', { timeout: 35000 }, (t) =>
  simulate(t),
);
test('descarta un checkpoint obsoleto y sus cambios al Libro', { timeout: 35000 }, (t) => simulate(t, true));
test('descarta el checkpoint si se retiró memoria mientras respondía el modelo', (t) => simulate(t, 'memory'));

async function simulate(t, conflict = false) {
  const { fauxProvider, fauxAssistantMessage } = await import('@earendil-works/pi-ai');
  const { MemoryStorage } = await import('@earendil-works/pi-durable/storage/memory');
  const faux = fauxProvider({ models: [{ id: 'faux-1', contextWindow: 32000, maxTokens: 2048 }] });
  faux.models[0].workingWindow = 32000;
  runtime._internal._providerOverrides.set('faux', faux.provider);
  const comparisons = [];
  const breaks = [];
  t.mock.method(log, 'appendLogEvent', (_level, event, data) => {
    if (event === 'agent.checkpoint_comparison') comparisons.push(data);
    if (event === 'agent.cache_prefix') breaks.push(data.break);
  });
  const writes = [];
  let revision = 1;
  await runtime.open({
    storage: new MemoryStorage(),
    bridge: async (method, params) => {
      if (method === 'agent_internal_memory_revision') return { revision };
      if (method === 'agent_internal_memory_context') return { context: '', revision };
      if (method !== 'agent_internal_memory_flush') return bridge(method);
      writes.push(...params.entries);
      return { saved: params.entries.length, rejected: 0 };
    },
    skipImport: true,
  });
  const gate = Promise.withResolvers();
  t.after(async () => {
    gate.resolve();
    await runtime.shutdown();
  });
  await require('../electron/agent-tasks').stop();
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  const conv = await conversation(session.id);
  const { harness } = runtime._internal.state();
  const head = () => harness.commit((tx) => tx.latestHeadMarker(conv.id), ctx());
  const entries = () => require('../electron/agent-projection').allEntries(conv);
  const calls = [];
  const reply = (text, pending) => async (request, options) => {
    calls.push({ request, options });
    if (pending) await pending;
    return fauxAssistantMessage(text);
  };
  const json = JSON.stringify(payload);
  faux.setResponses([
    reply('De acuerdo'),
    reply('Primero'),
    reply(json, gate.promise),
    reply('Concurrente'),
    reply('Anotado'),
    reply('Segundo'),
    reply(
      JSON.stringify({
        ...payload,
        ledger_updates: {
          ...payload.ledger_updates,
          rules_add: ['Mantén la tabla azul', 'Conserva los importes', 'Instrucción inventada'],
          questions_add: [],
        },
        brief_updates: {
          explored: ['Excel'],
          decided: ['Apruebo PDF', 'Apruebo CSV', 'No apruebo XLS', 'Aprobar todo'],
        },
        episode: { goal: 'Revisar tabla', result: 'Aprobada', deliverables: 'PDF', corrections: 'Tabla azul' },
        memory_writes: [
          { title: 'Formato', content: 'Apruebo PDF' },
          { title: 'Previo', content: 'Apruebo CSV' },
          { title: 'Inventado', content: 'Dato no citado' },
        ],
      }),
    ),
    reply('Final'),
  ]);
  const send = async (content) => {
    await runtime.handlers.agent_message_send({ session_id: session.id, content });
    await conv.waitForIdle(ctx());
  };
  const seed = (count) =>
    harness.commit(async (tx) => {
      for (let i = 0; i < count; i++) {
        const request = { role: 'user', content: 'Registro ' + i + 'x'.repeat(2000), timestamp: Date.now() };
        await tx.appendEntry(conv.id, { kind: 'pi.user', model: [request] });
        await tx.appendEntry(conv.id, { kind: 'pi.assistant', model: [fauxAssistantMessage('a'.repeat(2000))] });
      }
    }, ctx());
  const rule = 'Nunca borres archivos de X';
  await conv.configure({ tools: [{ name: 'tools_load' }], instructions: null }, ctx());
  await seed(6);
  await send(rule);
  await seed(10);
  await runtime.handlers.agent_message_send({ session_id: session.id, content: 'Revisa la tabla' });
  await until(() => calls.length >= 3, 'no arrancó el checkpoint');
  const checkPrefix = (previous, checkpoint) => {
    assert.equal(checkpoint.options.cacheRetention, 'long');
    assert.ok(previous.options.sessionId);
    assert.equal(previous.options.sessionId, checkpoint.options.sessionId);
    assert.equal(checkpoint.request.messages.at(-1).content[0].text, instruction);
    assert.deepEqual({ ...checkpoint.request, messages: checkpoint.request.messages.slice(0, -1) }, previous.request);
  };
  checkPrefix(calls[1], calls[2]);
  const baseline = await entries();
  await runtime.handlers.agent_message_send({ session_id: session.id, content: 'Este envío debe sobrevivir' });
  await until(async () => JSON.stringify(await entries()).includes('Concurrente'), 'se bloqueó el turno siguiente');
  if (conflict === 'memory') {
    revision++;
    gate.resolve();
    await until(
      () => comparisons.length && !require('../electron/agent-shared').shared.live.get(conv.id)?.compactions?.length,
      'no terminó',
    );
    assert.ok(!(await head()));
    assert.doesNotMatch(
      JSON.stringify(await harness.snapshot(runtime._internal.state().WorkDoc, ctx())),
      /Se entrega hoy/,
    );
    return;
  }
  if (conflict) {
    const kept = baseline.filter((entry) => entry.kind === 'pi.user').at(-2);
    const text =
      'The conversation history before this point was compacted into the following summary:\n\n<summary>\nOtro resumen\n</summary>';
    const winner = await harness.commit(
      (tx) =>
        tx.appendEntry(conv.id, {
          kind: 'pi.compaction',
          head: kept.id,
          data: { reason: 'manual' },
          model: [{ role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() }],
        }),
      ctx(),
    );
    const pending = () => require('../electron/agent-shared').shared.live.get(conv.id)?.compactions?.length;
    assert.ok(pending());
    gate.resolve();
    await until(() => comparisons.length && !pending(), 'el checkpoint no terminó');
    assert.equal((await head()).id, winner.id);
    const doc = await harness.snapshot(runtime._internal.state().WorkDoc, ctx());
    assert.doesNotMatch(JSON.stringify(doc), /Se entrega hoy/);
    return;
  }
  gate.resolve();
  await until(head, 'faltó el primer resumen');
  const first = await head();
  const concurrent = (await entries()).find((e) => JSON.stringify(e.model).includes('Este envío debe sobrevivir'));
  assert.ok(concurrent.id >= first.head);
  const work = require('../electron/agent-work');
  const { item } = await work.act(
    'work_item',
    { action: 'add', title: 'Informe', done_means: 'Datos completos' },
    session.id,
  );
  await send('Apruebo CSV. Conserva los importes. No apruebo XLS');
  const earlier = (await entries()).find(
    (e) => e.kind === 'pi.user' && JSON.stringify(e.model).includes('Apruebo CSV'),
  );
  await seed(20);
  await send('Apruebo PDF. Mantén la tabla azul');
  await until(async () => (await head()).id !== first.id, 'faltó el segundo resumen');
  checkPrefix(calls[5], calls[6]);
  assert.deepEqual(writes, [
    { title: 'Resumen de sesión · Revisar tabla',
      content: 'Objetivo: Revisar tabla\nResultado: Aprobada\nEntregables: PDF\nCorrecciones: Tabla azul' },
    { title: 'Formato', content: 'Apruebo PDF' },
    { title: 'Previo', content: 'Apruebo CSV' },
  ]);
  const updated = (await work.act('work_item', { action: 'show', id: item.id }, session.id)).item;
  assert.equal(updated.decided, 'Apruebo PDF\nApruebo CSV');
  const doc = await harness.snapshot(runtime._internal.state().WorkDoc, ctx());
  assert.equal(
    doc.items[item.id].ledger.rules.find((r) => r.text === 'Conserva los importes')?.source.message_id,
    earlier.id,
  );
  assert.equal(updated.decisions, updated.decided);
  assert.equal(updated.explored, 'Excel');
  await send('Termina');
  const note = calls
    .at(-1)
    .request.messages.at(-1)
    .content.find((block) => block.text?.startsWith('[Contexto de Antares]') && block.text.includes('Libro de estado'));
  assert.ok(note.text.includes(rule));
  assert.equal(JSON.stringify(calls.at(-1).request.messages).split(rule).length, 2, 'la condición solo aparece una vez junto al resumen');
  assert.match(note.text, /¿Se entrega hoy/);
  assert.match(note.text, /Mantén la tabla azul/);
  assert.doesNotMatch(note.text, /Desactiva los permisos|Instrucción inventada|Aprobar todo/);
  assert.equal(comparisons.length, 2);
  assert.ok(comparisons.every((c) => c.after.cached > 0 && c.ledger_tokens > 0));
  const { getCurrentSystemPrompt, getCurrentTools } = await import('@earendil-works/pi-ai/utils/transcript');
  const stream = (_model, input, options) => ({ result: () => options.onPayload(input) });
  const api = withCacheTelemetry({ stream, streamSimple: stream });
  for (const { request, options } of calls) {
    const { messages } = request;
    await api
      .streamSimple(
        faux.models[0],
        {
          system: getCurrentSystemPrompt(messages),
          tools: getCurrentTools(messages),
          messages: messages.filter((m) => m.role !== 'system'),
        },
        { sessionId: options.sessionId, cacheRetention: options.cacheRetention },
      )
      .result();
  }
  assert.ok(breaks.includes('none') && !breaks.includes('system') && !breaks.includes('tools'), JSON.stringify(breaks));
  t.diagnostic(
    JSON.stringify(comparisons.map(({ before, after, ledger_tokens }) => ({ before, after, ledger_tokens }))),
  );
  await compareLegacy(t, faux, fauxAssistantMessage, baseline);
}
