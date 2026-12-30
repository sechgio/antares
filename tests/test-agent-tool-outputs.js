'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const outputs = require('../electron/agent-tool-outputs');

test('la salida extensa de Electron es paginable solo en su conversación', () => {
  const cache = new Map();
  const text = 'inicio' + '😀"'.repeat(49996) + '!!';
  const result = JSON.parse(outputs.preview(cache, 'a', text, true));
  assert.equal(result.total_chars, 100000);
  assert(result.isError && result.preview.startsWith('inicio') && result.tail.endsWith('!!'));
  const args = { output_id: result.output_id, limit: 2400 };
  assert.throws(() => outputs.read(cache, 'b', args), /conversación/);
  let full = '';
  do {
    const page = outputs.read(cache, 'a', args);
    full += page.content;
    args.offset = page.next_offset;
  } while (args.offset !== null);
  assert.equal(full, text);
});

test('dos salidas que completan el presupuesto siguen disponibles hasta expulsar la más antigua', () => {
  const cache = new Map();
  const text = 'a'.repeat(4 * 1024 * 1024);
  const first = JSON.parse(outputs.preview(cache, 'a', text, false));
  const second = JSON.parse(outputs.preview(cache, 'b', text, false));
  const page = (session, id) => outputs.read(cache, session, { output_id: id, limit: 1 });
  assert.equal(page('a', first.output_id).content, 'a');
  assert.equal(page('b', second.output_id).content, 'a');
  outputs.preview(cache, 'b', 'c'.repeat(6001), false);
  assert.throws(() => page('a', first.output_id), /disponible/);
  assert.equal(page('b', second.output_id).content, 'a');
});

test('una salida mayor que el presupuesto sigue paginable sin retener el texto en memoria', () => {
  const cache = new Map();
  const limit = 8 * 1024 * 1024;
  const prefix = 'a'.repeat(19199);
  const text = prefix + '😀' + 'b'.repeat(limit - prefix.length - 4) + '終😀';
  assert.equal(text.length, limit + 1);
  const preview = outputs.preview(cache, 'a', text, false);
  const { output_id, total_chars, tail } = JSON.parse(preview);
  assert.ok(preview.length <= 6000 && tail.endsWith('終😀'));
  assert.equal(total_chars, text.length - 2);
  assert.throws(() => outputs.read(cache, 'b', { output_id }), /conversación/);
  const middle = outputs.read(cache, 'a', { output_id, offset: 19198, limit: 4 });
  assert.equal(middle.content, 'a😀bb');
  assert.equal(middle.next_offset, 19202);
  const last = outputs.read(cache, 'a', { output_id, offset: total_chars - 2 });
  assert.equal(last.content, '終😀');
  assert.equal(last.next_offset, null);
  assert.ok([...cache.values()].reduce((size, entry) => size + (entry.text?.length ?? 0), 0) <= limit);
  const { db } = cache.get(output_id);
  outputs.preview(cache, 'b', 'c'.repeat(6001), false);
  assert.equal(db.isOpen, false);
  assert.throws(() => outputs.read(cache, 'a', { output_id }), /disponible/);
});

test('el borrado de la conversación y el cierre del agente liberan las salidas temporales', async (t) => {
  const runtime = require('../electron/agent-runtime');
  const { fauxProvider } = await import('@earendil-works/pi-ai');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'antares-outputs-'));
  const bridge = async (method) => {
    if (method === 'agent_internal_provider')
      return { style: 'openai_chat', base_url: 'http://unused', api_key: 'test' };
    if (method === 'agent_internal_artifacts') return { artifacts: [], questions: [], context: {} };
    if (method === 'agent_internal_memory_context') return { context: '' };
    if (method === 'agent_internal_tools') return { tools: [] };
    if (method === 'agent_internal_activity') return { attention: {} };
    if (method === 'agent_internal_approvals_pending') return { approvals: [] };
    return require('./helpers/session-cleanup')(method);
  };
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await runtime.open({ dir, dbPath: path.join(dir, 'agent.sqlite'), bridge, skipImport: true });
  runtime._internal._providerOverrides.set('faux', fauxProvider().provider);
  const state = runtime._internal.state();
  const create = async () =>
    (await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' })).session.id;
  const a = await create();
  const b = await create();
  const add = (id) => {
    const text = 'x'.repeat(8 * 1024 * 1024 + 1);
    const { output_id } = JSON.parse(outputs.previewForTool('session_read_turns', state, id, { text }));
    return state.toolOutputs.get(output_id).db;
  };
  const first = add(b);
  await runtime.handlers.agent_session_delete({ id: a });
  assert.equal(first.isOpen, true);
  await runtime.handlers.agent_session_delete({ id: b });
  assert.equal(first.isOpen, false);
  const last = add(await create());
  await runtime.shutdown();
  assert.equal(last.isOpen, false);
});
