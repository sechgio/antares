'use strict';

const assert = require('node:assert/strict');
const { shared } = require('../electron/agent-shared');
const runtime = require('../electron/agent-runtime');

async function main() {
  const calls = [];
  shared.state = { SessionsDoc: {}, harness: { snapshot: async () => ({ sessions: { s1: { id: 's1' } } }) } };
  shared.deps = { chord: { BACKGROUND_CONTEXT: {} }, bridge: async (method, params) => {
    calls.push({ method, params });
    return { kind: 'text', name: 'a.txt', text: 'Hola' };
  } };
  const preview = runtime.handlers.agent_file_preview;
  await preview({ session_id: 's1', resource: 'informe.pdf', selected_file: 'C:\\secret.txt', page: 1 });
  assert.deepEqual(calls.pop(), { method: 'agent_internal_file_preview', params: {
    session_id: 's1', resource: 'informe.pdf', page: 1, sheet: 0,
  } });
  shared.attachments.set('a1', { path: 'C:\\chosen.xlsx', kind: 'files', created: Date.now() });
  await preview({ session_id: 's1', attachment_id: 'a1', page: 2, sheet: 1 });
  assert.deepEqual(calls.pop().params, { session_id: 's1', selected_file: 'C:\\chosen.xlsx', page: 2, sheet: 1 });
  assert(shared.attachments.has('a1'), 'previsualizar no consume el adjunto');
  shared.attachments.set('old', { path: 'C:\\old.txt', kind: 'files', created: 0 });
  shared.attachments.set('folder', { path: 'C:\\folder', kind: 'folder', created: Date.now() });
  for (const args of [
    { session_id: 'missing', resource: 'a.pdf' }, { session_id: 's1', attachment_id: 'unknown' },
    { session_id: 's1', attachment_id: 'old' }, { session_id: 's1', attachment_id: 'folder' },
    { session_id: 's1' }, { session_id: 's1', resource: 'a.pdf', attachment_id: 'a1' },
    { session_id: 's1', resource: 'a.pdf', page: -1 }, { session_id: 's1', resource: 'a.pdf', sheet: true },
    { session_id: 's1', resource: 'a.pdf', attachment_id: 1 }, { session_id: 's1', resource: 'a.pdf', page: 1e30 },
  ]) await assert.rejects(() => preview(args));
  assert.equal(calls.length, 0, 'las solicitudes inválidas no alcanzan el backend');
  const info = runtime.handlers.agent_file_info;
  await info({ session_id: 's1', resources: ['a.xlsx', 'b.pdf'], extra: 'x' });
  assert.deepEqual(calls.pop(), { method: 'agent_internal_file_info', params: { session_id: 's1', resources: ['a.xlsx', 'b.pdf'] } });
  for (const args of [
    { session_id: 'missing', resources: ['a.pdf'] }, { session_id: 's1', resources: [] },
    { session_id: 's1', resources: Array(21).fill('a.pdf') }, { session_id: 's1', resources: [1] }, { session_id: 's1' },
  ]) await assert.rejects(() => info(args));
  assert.equal(calls.length, 0, 'las consultas inválidas de tamaño no alcanzan el backend');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-file-save-'));
  const source = path.join(dir, 'valo.xlsx');
  fs.writeFileSync(source, 'excel');
  shared.deps.bridge = async (method, params) => {
    calls.push({ method, params });
    if (params.resource === 'falta.xlsx') throw new Error('El archivo ya no existe o no está autorizado');
    return { path: source, name: 'valo.xlsx' };
  };
  const target = path.join(dir, 'copia.xlsx');
  let dialogOptions;
  shared.dialog = { showSaveDialog: async (_win, options) => { dialogOptions = options; return { canceled: false, filePath: target }; } };
  assert.deepEqual(await runtime.handlers.agent_file_save({ session_id: 's1', resource: 'valo.xlsx' }), { saved: true, name: 'copia.xlsx' });
  assert.equal(fs.readFileSync(target, 'utf8'), 'excel');
  assert.equal(dialogOptions.defaultPath, 'valo.xlsx');
  assert.deepEqual(calls.pop(), { method: 'agent_internal_file_resolve', params: { session_id: 's1', resource: 'valo.xlsx' } });
  shared.dialog = { showSaveDialog: async () => ({ canceled: true }) };
  assert.deepEqual(await runtime.handlers.agent_file_save({ session_id: 's1', resource: 'valo.xlsx' }), { cancelled: true });
  await assert.rejects(() => runtime.handlers.agent_file_save({ session_id: 's1', resource: 'falta.xlsx' }));
  await assert.rejects(() => runtime.handlers.agent_file_save({ session_id: 'missing', resource: 'valo.xlsx' }));
  const html = runtime.handlers.agent_file_open_html;
  const opened = [];
  shared.browser = { openHtml: async (...args) => opened.push(args) };
  await assert.rejects(() => html({ session_id: 'missing', resource: 'informe.html' }));
  await assert.rejects(() => html({ session_id: 's1', resource: 'falta.xlsx' }), /no está autorizado/);
  await assert.rejects(() => html({ session_id: 's1', resource: 'informe.html' }), /Selecciona un archivo HTML/);
  assert.deepEqual(opened, []);
  const resolve = shared.deps.bridge;
  const report = path.join(dir, 'informe.HTML');
  shared.deps.bridge = async (method, params) => {
    assert.equal(method, 'agent_internal_file_resolve');
    assert.deepEqual(params, { session_id: 's1', resource: 'informe.HTML' });
    return { path: report };
  };
  assert.deepEqual(await html({ session_id: 's1', resource: 'informe.HTML' }), { opened: true });
  assert.deepEqual(opened, [[report, 's1']]);
  shared.deps.bridge = resolve;
  delete shared.browser;
  calls.length = 0;
  const forwarded = await runtime.handlers.agent_attach({ kind: 'files', session_id: 's1', resources: ['valo.xlsx'] });
  assert.deepEqual(forwarded.attachments.map((item) => item.name), ['valo.xlsx']);
  assert.equal(shared.attachments.get(forwarded.attachments[0].id).path, source);
  await assert.rejects(() => runtime.handlers.agent_attach({ kind: 'files', session_id: 'missing', resources: ['valo.xlsx'] }));
  await assert.rejects(() => runtime.handlers.agent_attach({ kind: 'files', session_id: 's1', resources: [1] }));
  delete shared.dialog;
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('Vista previa nativa: permisos, adjuntos, expiración y parámetros verificados.');
}

main().catch((error) => { console.error(error); process.exit(1); });
