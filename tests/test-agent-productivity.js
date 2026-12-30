'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const runtime = require('../electron/agent-runtime');
const { shared, requireSession } = require('../electron/agent-shared');
const metrics = require('../electron/agent-productivity');

test('el límite detiene solo la sesión que lo alcanzó y se puede quitar', async (t) => {
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const path = require('node:path');
  const fs = require('node:fs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'antares-productivity-'));
  const { fauxProvider } = await import('@earendil-works/pi-ai');
  const { bridge } = require('./helpers/agent-broker-bridge')();
  const open = async () =>
    runtime.open({
      dir,
      storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
      bridge,
      skipImport: true,
    });
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await open();
  runtime._internal._providerOverrides.set('faux', fauxProvider().provider);
  const create = async () => {
    const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
    return requireSession(session.id);
  };
  const first = await create();
  const other = await create();
  const { harness, ctx } = runtime._internal.state();
  await harness.commit(async (tx) => {
    const usage = await tx.doc(shared.deps.pi.UsageDoc, first.conversationId);
    usage.models['faux/faux-1'] = { input: 40, output: 20, cost: { total: 0.5 } };
  }, ctx);
  const limit = (value) => runtime.handlers.agent_session_budget_set({ id: first.id, spend_limit_usd: value });
  await assert.rejects(limit(-2));
  const flow_routines = [{ content: 'Revisar las cifras', cron: '0 8 * * 1' }];
  const input = { name: 'Revisor', tools: [], instructions: 'Verifica el total.' };
  await assert.rejects(
    runtime.handlers.agent_profile_save({
      ...input,
      flow_routines: [{ content: 'dato@example.com', every_minutes: 5 }],
    }),
  );
  const { profile } = await runtime.handlers.agent_profile_save({ ...input, flow_routines });
  await limit(0.5);
  await runtime.shutdown();
  await open();
  runtime._internal._providerOverrides.set('faux', fauxProvider().provider);
  const saved = (await runtime.handlers.agent_profiles_list({})).profiles.find((p) => p.id === profile.id);
  assert.deepEqual(saved.flow_routines, flow_routines);
  assert.equal((await runtime.handlers.agent_tasks_list({})).tasks.length, 0);
  await assert.rejects(
    runtime.handlers.agent_message_send({ session_id: first.id, content: 'continúa' }),
    /tope de gasto/,
  );
  const { sessions } = await runtime.handlers.agent_productivity_list({});
  const stored = sessions.find((item) => item.id === first.id);
  assert.equal(stored.cost_usd, 0.5);
  assert.equal(stored.spend_limit_usd, 0.5);
  await metrics.checkAdmission(other);
  await limit(null);
  await metrics.checkAdmission(await requireSession(first.id));
  assert.equal((await requireSession(first.id)).spend_limit_usd, undefined);
});

test('cuando el gasto alcanza el tope entre llamadas se pausa el turno con un aviso', async (t) => {
  const { MemoryStorage } = await import('@earendil-works/pi-durable');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai');
  const { bridge } = require('./helpers/agent-broker-bridge')();
  await runtime.open({ storage: new MemoryStorage(), bridge, skipImport: true });
  t.after(() => runtime.shutdown());
  const faux = fauxProvider({ models: [{ id: 'faux-1', cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } }] });
  runtime._internal._providerOverrides.set('faux', faux.provider);
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('canvas_list', {})], { stopReason: 'toolUse' }),
    fauxAssistantMessage('No debe consumir esta respuesta'),
  ]);
  await runtime.handlers.agent_session_budget_set({ id: session.id, spend_limit_usd: 0.000001 });
  const params = { session_id: session.id };
  await runtime.handlers.agent_message_send({ ...params, content: 'Lista los lienzos' });
  const deadline = performance.now() + 10000;
  let result;
  do {
    assert.ok(performance.now() < deadline, 'No apareció el aviso del tope');
    await new Promise((resolve) => setImmediate(resolve));
    result = await runtime.handlers.agent_messages_list(params);
  } while (!result.messages.some((item) => item.content?.includes('tope de gasto')));
  assert.equal(faux.state.callCount, 1);
  assert.equal(result.resumable, true);
});

test('cuenta solo cierres con éxito y distingue tarifas desconocidas', () => {
  const entries = ['exito', 'fallo', 'requiere_accion', undefined].map((outcome) => ({ model: [{ outcome }] }));
  assert.equal(metrics.completed(entries), 1);
  assert.equal(metrics.cost({ models: { 'otro/m': { input: 20 } } }), null);
  assert.equal(metrics.cost({ models: { 'openai/gpt-4o-mini': { input: 1e6 } } }), 0.15);
});

test('la biblioteca agrupa dos tareas y muestra una sola revisión por archivo', () => {
  const { visible, latest } = require('../electron/agent-library');
  assert.equal(visible({ incognito: true }), false);
  assert.equal(visible({ deleted: true }), false);
  assert.equal(visible({ incognito_periods: [[1, 2]] }), false);
  const groups = [
    {
      session: { updated_at: 2 },
      items: [
        { id: 'pdf', modified_at: 3 },
        { id: 'zip', modified_at: 2 },
      ],
    },
    { session: { updated_at: 1 }, items: [{ id: 'pdf', modified_at: 1 }] },
  ];
  assert.deepEqual(latest(groups), groups[0].items);
});
