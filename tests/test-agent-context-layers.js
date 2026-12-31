'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { shared } = require('../electron/agent-shared');
const { prepareTurnRequest } = require('../electron/agent-memory-context');
const { withCacheTelemetry } = require('../electron/agent-cache-telemetry');

test('el índice de memoria conserva el prefijo y el presupuesto sin persistir mensajes privados', async (t) => {
  const session = { id: 'layers', conversationId: 'layers' };
  const events = [];
  t.mock.method(require('../electron/app-log'), 'appendLogEvent', (_, name, data) => events.push({ name, ...data }));
  const stream = (_, input, options) => ({ result: () => options.onPayload(input) });
  const api = withCacheTelemetry({ stream, streamSimple: stream });
  const old = { state: shared.state, deps: shared.deps };
  t.after(() => {
    Object.assign(shared, old);
    shared.turns.delete(session.id);
  });
  let selected = { revision: 1, withdrawn: [], context: 'Preferencia privada' };
  shared.deps = { chord: { BACKGROUND_CONTEXT: {} }, bridge: async () => selected };
  shared.state = { harness: { commit: async (fn) => fn({ latestHeadMarker: async () => null }) } };
  const raw = [];
  async function send(content) {
    raw.push({ role: 'user', content, timestamp: raw.length + 1 });
    const request = await prepareTurnRequest(raw, session, null, {});
    await api.stream({}, { messages: request.messages }, { sessionId: session.id }).result();
    return request.messages;
  }
  require('../electron/agent-turn-state').turnState(session.id).responseNote = 'Responde de forma breve';
  const first = await send('revisa mi informe');
  const second = await send('Revisa mi informe.');
  assert.deepEqual(second[0], first[0]);
  assert.equal(events.filter((e) => e.name === 'agent.cache_prefix').at(-1).break, 'none');
  assert.equal(JSON.stringify(second).split('Preferencia privada').length, 2);
  const cached = events.filter((e) => e.name === 'agent.context_layers');
  assert.equal(cached[1].memory_prefix, cached[0].memory);
  assert.equal(cached[1].total, 0);
  selected = { revision: 2, withdrawn: [], context: 'Otra selección' };
  const third = await send('consulta las ventas');
  assert.deepEqual(third.slice(0, 2), second);
  assert.match(JSON.stringify(third[2]), /Otra selección/);
  selected = { revision: 3, context: 'L'.repeat(40000), references: [{ title: 'Z'.repeat(10000) }] };
  const huge = (await send('actualiza')).at(-1).content.at(-1).text;
  assert.ok(huge.length <= 4096 * 4);
  const layers = events.findLast((e) => e.name === 'agent.context_layers');
  assert.ok(layers.memory > 0 && layers.memory <= 1536 && layers.total <= 4096);
  assert.doesNotMatch(JSON.stringify([events, raw]), /Preferencia privada/);
  session.incognito = true;
  assert.doesNotMatch(JSON.stringify(await send('otro')), /Preferencia privada|Otra selección/);
});

test('el umbral se valida por modelo, se conserva al reabrir y se restaura por conversación', async (t) => {
  const runtime = require('../electron/agent-runtime');
  const { openNodeSqliteStorage } = await import('@earendil-works/pi-durable/storage/sqlite/node');
  const { fauxProvider } = await import('@earendil-works/pi-ai');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'antares-threshold-'));
  const { bridge } = require('./helpers/agent-broker-bridge')();
  const open = async () => {
    await runtime.open({
      dir,
      storage: await openNodeSqliteStorage(path.join(dir, 'agent.sqlite')),
      bridge,
      skipImport: true,
    });
    runtime._internal._providerOverrides.set('faux', fauxProvider().provider);
  };
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await open();
  const create = async () =>
    (await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' })).session.id;
  const first = await create();
  const other = await create();
  const read = async (session_id) => (await runtime.handlers.agent_messages_list({ session_id })).compaction_thresholds;
  const set = (threshold_tokens) => runtime.handlers.agent_session_threshold_set({ id: first, threshold_tokens });
  const initial = await read(first);
  assert.equal(initial.source, 'recommended');
  await assert.rejects(set(initial.max + 1));
  await assert.rejects(set(initial.min - 1));
  await set(initial.min);
  assert.deepEqual(await read(other), initial);
  await runtime.shutdown();
  fs.writeFileSync(path.join(dir, 'compaction.json'), JSON.stringify({ threshold_tokens: initial.max }));
  await open();
  assert.equal((await read(first)).compact, initial.min);
  assert.equal((await read(first)).source, 'session');
  await set(null);
  assert.equal((await read(first)).source, 'workspace');
  assert.equal((await read(first)).compact, initial.max);
});

test('el resumen cambia lecturas antiguas grandes por referencias y conserva las recientes y los errores', () => {
  const { serializeTranscript } = require('../electron/agent-compaction');
  const result = (id, text, isError = false) => ({
    role: 'toolResult',
    toolName: 'fs_read',
    toolCallId: id,
    content: [{ type: 'text', text }],
    isError,
  });
  const outputs = require('../electron/agent-tool-outputs');
  const cache = new Map();
  const preview = outputs.preview(cache, 'test', 'detalle original '.repeat(900));
  const messages = [
    result('long', preview),
    {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'old', name: 'fs_read', arguments: { path: 'enero.csv' } }],
    },
    result('old', 'VIEJO'.repeat(1800)),
    result('error', 'EACCES'.repeat(1600), true),
    result('a', 'a'),
    result('b', 'b'),
    result('c', 'reciente'.repeat(1500)),
  ];
  const transcript = serializeTranscript(messages);
  assert.match(transcript, /omitido para ahorrar contexto:.*old.*enero.csv/);
  assert.doesNotMatch(transcript, /VIEJO/);
  assert.match(transcript, /reciente/);
  assert.match(transcript, /EACCES/);
  assert.ok(messages[2].content[0].text.startsWith('VIEJO'));
  const output_id = transcript.match(/local:[a-f0-9-]+/)?.[0];
  assert.match(transcript, /shell_output/);
  assert.match(outputs.read(cache, 'test', { output_id }).content, /^detalle original/);
  assert.throws(() => outputs.read(cache, 'other', { output_id }));
  const { pruneForSummary } = require('../electron/agent-request-budget');
  const wrapped = result('long', '<tool_output origin="fs_read">\n' + preview + '\n</tool_output>');
  const [pruned] = pruneForSummary([wrapped, ...messages.slice(-3)]);
  assert.match(pruned.content[0].text, /^<tool_output origin="fs_read">[\s\S]*shell_output[\s\S]*<\/tool_output>$/);
});

test('la verificación detecta una condición perdida y no expone el bloque privado sin memoria', async (t) => {
  const records = require('../electron/agent-compaction-record');
  const session = { id: 'validation', conversationId: 'validation', incognito: true };
  const old = { state: shared.state, deps: shared.deps };
  t.after(() => {
    Object.assign(shared, old);
    shared.turns.delete(session.id);
  });
  shared.state = {};
  shared.deps = { bridge: async () => ({ context: '', revision: 2 }) };
  const data = await records.continuityData(
    session,
    null,
    [],
    (text) => text,
    'Condiciones vigentes\n- usa siempre PDF',
  );
  const view = { entries: [{ id: 1 }, { id: 2 }], messages: [], contributions: [[], []] };
  const result = await records.recordSummary(session, view, 1, { summary: 'Resumen' }, data, performance.now());
  await assert.rejects(records.committed(session, { head: 2 }, 'Resumen'), /Faltan condiciones/);
  const previous =
    'The conversation history before this point was compacted into the following summary:\n<summary>\n' +
    result.summary +
    '\n</summary>';
  const { messages } = await prepareTurnRequest(
    [
      { role: 'user', content: previous },
      { role: 'user', content: 'continúa' },
    ],
    session,
    null,
    {},
  );
  assert.doesNotMatch(messages[0].content, /usa siempre PDF/);
  assert.match(messages[0].content, /Resumen/);
});

test('el tope común reserva el libro y la memoria y mantiene completas las citas', (t) => {
  const { prepareLayers } = require('../electron/agent-context-layers');
  const previous = shared.state;
  shared.state = {};
  t.after(() => {
    shared.state = previous;
  });
  let counts;
  t.mock.method(require('../electron/app-log'), 'appendLogEvent', (_, name, data) => {
    if (name === 'agent.context_layers') counts = data;
  });
  const session = { id: 'big', conversationId: 'big' };
  const input = 'Encargo '.repeat(4000);
  const memory = { context: 'M'.repeat(5900), revision: 2 };
  const quote = 'Cita ' + 'C'.repeat(950);
  const layers = {
    rules: 'R'.repeat(5000),
    ledger: 'L'.repeat(8500),
    hints: 'H'.repeat(1650),
    citations: quote,
  };
  const [row] = prepareLayers([{ role: 'user', content: input }], 0, session, memory, [], 'q', layers);
  assert.equal(row.content[0].text, input);
  const note = row.content[1].text;
  assert.ok(note.length <= 4096 * 4);
  assert.equal(counts.total, Math.ceil(note.length / 4));
  assert.equal(counts.rules, 768);
  assert.equal(counts.ledger, 1500);
  assert.ok(counts.memory > 1400 && counts.memory <= 1536);
  assert.ok(counts.hints <= 448 && counts.citations <= 640);
  assert.ok(note.includes(quote) || !note.includes('Cita '));
});
