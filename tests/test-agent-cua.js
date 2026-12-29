'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { throws, rejects } = require('node:assert/strict');
const { assert, finish, stubModule } = require('./helpers/harness');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-cua-test-'));
const driverDir = path.join(tmp, 'resources', 'cua-driver');
fs.mkdirSync(driverDir, { recursive: true });
const fakeExe = Buffer.from('binario falso de cua-driver');
fs.writeFileSync(path.join(driverDir, 'cua-driver.exe'), fakeExe);
const writeManifest = (sha256) => fs.writeFileSync(path.join(driverDir, 'manifest.json'),
  JSON.stringify({ binaries: [{ path: 'cua-driver.exe', sha256 }] }));
writeManifest(crypto.createHash('sha256').update(fakeExe).digest('hex'));
process.resourcesPath = path.join(tmp, 'resources');

stubModule('electron/canvas-assets.js', { antaresUserData: (...parts) => path.join(tmp, 'user', ...parts) });
stubModule('electron', { nativeImage: { createFromBuffer: (buffer) => ({
  isEmpty: () => buffer.length === 0, toJPEG: () => Buffer.from('jpeg'), getSize: () => ({ width: 640, height: 400 }),
}) } });

const spawned = [];
const calls = [];
let answers = {};
function fakeChild(args, options) {
  const child = Object.assign(new EventEmitter(), {
    args, options, killed: false, stdout: new PassThrough(), stderr: new PassThrough(),
    kill() { this.killed = true; this.emit('exit', 0); },
  });
  child.stdin = { write(line) {
    const message = JSON.parse(line);
    if (message.id === undefined) return;
    if (message.method === 'tools/call') calls.push(message.params);
    const result = message.method === 'initialize' ? { serverInfo: { name: 'cua-driver' } }
      : (answers[message.params.name] || { content: [], structuredContent: {} });
    setImmediate(() => child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`));
  } };
  if (args[0] === 'serve') setImmediate(() => child.stderr.write('Cua Driver daemon listening on pipe\n'));
  spawned.push(child);
  return child;
}
childProcess.spawn = (exe, args, options) => fakeChild(args, options);

const cua = require('../electron/agent-cua');
const { toolFailure } = require('../electron/agent-script');
const { nativeToolSpecs, nativeToolContext } = require('../electron/agent-native-tools');

function fixture(id, snapshot, elements = [], extra = {}) {
  return { pid: 72, window_id: id, app_name: 'Editor.exe', window_title: 'Documento ' + id,
    snapshot_id: snapshot, elements, ...extra };
}

async function testTargets() {
  const sessionId = 'demo-A';
  const remember = (state) => cua.remember('get_window_state', {}, state, sessionId);
  const target = { pid: 72, element_token: 's00000002:0' };
  const field = { role: 'Edit', label: 'Cantidad', element_token: target.element_token };
  remember(fixture(1, 's00000001', [{ ...field, label: 'Precio', element_token: 's00000001:0' }]));
  remember(fixture(2, 's00000002', [field]));
  const context = cua.approvalContext('cua_type_text', target, sessionId);
  assert(context.window === 'Documento 2' && context.element.includes('Cantidad'),
    'el token elige la segunda ventana de un mismo proceso');
  const approve = (params, session = sessionId) => cua.approvalContext('cua_click', params, session);
  throws(() => approve({ pid: 72 }), /ventana/i);
  throws(() => approve({ ...target, pid: 88 }), /ventana/i);
  throws(() => approve({ ...target, window_id: 1 }), /ventana/i);
  throws(() => approve(target, 'demoA'), /ventana/i);
  answers.list_windows.structuredContent.windows = [1, 2].map((id) =>
    ({ pid: 72, window_id: id, title: 'Documento ' + id, app_name: 'Editor.exe' }));
  answers.type_text = { structuredContent: { effect: 'confirmed' } };
  const before = calls.length;
  for (const mismatch of [{ pid: 88 }, { window_id: 1 }]) {
    await rejects(cua.run('cua_type_text', { ...target, ...mismatch, text: '12' }, { sessionId }), /control.*ventana/i);
  }
  assert(calls.length === before, 'un PID o HWND incompatible con el token se rechaza antes de llamar al driver');
  answers.list_windows.structuredContent.invalidated_snapshot_ids = ['s00000002'];
  await rejects(cua.run('cua_type_text', { ...target, text: '12' }, { sessionId }), /control.*ventana/i);
  assert(calls.at(-1).name === 'list_windows', 'la revalidación que invalida el token detiene la escritura');
  throws(() => approve(target), /ventana/i);
  assert(approve({ pid: 72, element_token: 's00000001:0' }).element.includes('Precio'), 'A conserva su control');
  delete answers.list_windows.structuredContent.invalidated_snapshot_ids;
  const fresh = { pid: 72, element_token: 's00000005:0', text: '12' };
  remember(fixture(2, 's00000005', [{ ...field, label: 'Importe', element_token: fresh.element_token }]));
  const pending = cua.run('cua_type_text', fresh, { sessionId });
  remember(fixture(2, 's00000005', [{ ...field, element_token: fresh.element_token }]));
  await rejects(pending, /control.*cambi/i);
  assert(!calls.slice(before).some((c) => c.name === 'type_text'), 'una relectura que reutiliza el token detiene el envío');
  assert(approve(fresh).element.includes('Cantidad'), 'la nueva lectura conserva su propio control para aprobar');
  answers.type_text.structuredContent.invalidated_snapshot_ids = ['s00000005'];
  const result = await cua.run('cua_type_text', fresh, { sessionId });
  assert(result.pid === 72 && result.window_id === 2 && result.target_label === 'Cantidad' && result.target_role === 'Edit',
    'el recibo conserva el campo de la ventana correcta aunque la escritura invalide el token');
  throws(() => approve(fresh), /ventana/i);
  remember(fixture(2, 's00000002', [field]));
  answers.list_windows.structuredContent.windows[1].title = 'Otro documento';
  const sent = calls.filter((c) => c.name === 'type_text').length;
  await rejects(cua.run('cua_type_text', { ...target, text: '12' }, { sessionId }), /ventana/i);
  assert(calls.filter((c) => c.name === 'type_text').length === sent, 'un título distinto detiene la entrega');
  remember(fixture(2, 's00000002', [field]));
  remember(fixture(2, 's00000003'));
  throws(() => approve(target), /ventana/i);
  await rejects(cua.run('cua_click', target, { sessionId }), /ventana/i);
  remember(fixture(2, 's00000002', [field]));
  remember(fixture(1, 's00000004', [], { invalidated_snapshot_ids: ['s00000002'] }));
  throws(() => approve(target), /ventana/i);
  remember(fixture(2, 's00000002', [field]));
  answers.list_windows.structuredContent.windows[1].title = 'Documento 2';
  answers.type_text = { structuredContent: { effect: 'confirmed', window_id: 1 } };
  await rejects(cua.run('cua_type_text', { ...target, text: '12' }, { sessionId }),
    { uncertain: true, computerTarget: { pid: 72, window_id: 2 } });
  throws(() => approve(target), /ventana/i);
  remember(fixture(2, 's00000002', [field]));
  answers.type_text = { isError: true, content: [{ type: 'text', text: 'Error: canario de escritura' }] };
  await rejects(cua.run('cua_type_text', { ...target, text: 'canario de escritura' }, { sessionId }),
    (error) => !error.message.includes('canario de escritura'));
}

async function testReads() {
  const opts = { sessionId: 'demo-B' };
  const read = (params = {}, options = opts) =>
    cua.run('cua_window_state', { pid: 72, window_id: 2, ...params }, options);
  answers.get_window_state = { structuredContent: fixture(2, 's00000005', [],
    { truncated: true, truncation_reason: 'timeout' }) };
  const partial = await read();
  assert(partial.truncated && /tiempo/i.test(partial.note) && calls.at(-1).arguments.include_screenshot === false,
    'señala lectura incompleta por plazo sin captura por defecto');
  assert(partial.window_title === 'Documento 2' && partial.app_name === 'Editor.exe',
    'la página proyectada conserva la identidad de la ventana');
  const elements = Array.from({ length: 300 }, (_, i) =>
    ({ element_index: i, role: 'Button', label: 'Boton ' + i, element_token: 's00000006:' + i }));
  elements[299].focused = true;
  answers.get_window_state.structuredContent = fixture(2, 's00000006', elements);
  await read({}, { sessionId: 'demoB' });
  const other = calls.at(-1).arguments;
  let page = await read();
  assert(calls.at(-1).arguments.timeout_ms === 5000 && !other.timeout_ms && other.session !== calls.at(-1).arguments.session,
    'el plazo ampliado se limita a la siguiente lectura autorizada de la misma sesión y ventana');
  assert(page.projection_truncated && page.next_cursor && page.elements[0].element_index === 299,
    'el control enfocado llega en la primera página');
  const cursor = page.next_cursor;
  const before = calls.length;
  await rejects(read({ cursor }, { sessionId: 'demoB' }), /página/i);
  await rejects(read({ cursor, window_id: 1 }), /página/i);
  const tokens = [];
  while (page) {
    assert(JSON.stringify(page).length <= 6000, 'la página conserva sus elementos antes del resumen');
    tokens.push(...page.elements.map((item) => item.element_token));
    if (!page.next_cursor) break;
    page = await read({ cursor: page.next_cursor });
    if (tokens.length > 300) throw new Error('Paginación no avanza');
  }
  assert(tokens.length === 300 && new Set(tokens).size === 300 && page.cached === true && calls.length === before,
    'las páginas completan la misma instantánea sin volver a recorrer el árbol');
  elements[0].label = 'X'.repeat(12000);
  const next = await read({ query: 'Boton 295' });
  assert(!calls.at(-1).arguments.timeout_ms && next.elements[0].element_index === 295 && JSON.stringify(next).length <= 6000,
    'una lectura útil restablece el plazo y conserva la coincidencia aunque una etiqueta desborde el presupuesto');
  await rejects(read({ cursor }), /página/i);
  const previous = next.next_cursor;
  answers.get_window_state.structuredContent = fixture(2, 's00000007', [
    { role: 'Edit', label: 'Clave', is_password: true, value: 'dato privado', element_token: 's00000007:0' },
  ]);
  const hidden = await read();
  assert(!JSON.stringify(hidden).includes('dato privado') && !hidden.elements[0].element_token,
    'un control marcado como contraseña no expone su valor ni permite actuar con su token');
  throws(() => cua.approvalContext('cua_type_text', { element_token: 's00000007:0' }, opts.sessionId), /ventana/i);
  answers.get_window_state.structuredContent = fixture(2, 's00000007', [
    { role: 'Edit', label: 'API key', value: 'dato privado', element_token: 's00000007:1' },
    { role: 'Edit', sensitive: true, value: 'dato privado', element_token: 's00000007:2' },
    { role: 'Edit', isPassword: true, value: 'dato privado', element_token: 's00000007:3' },
    { role: 'Edit', label: 'Mensaje', value: 'dato visible' },
  ]);
  const anonymous = await read({}, {});
  assert(!JSON.stringify(anonymous).includes('dato privado') && !anonymous.elements.some((row) => row.element_token)
    && anonymous.elements[3].value === 'dato visible', 'sin sesión también se ocultan los datos y tokens sensibles');
  await rejects(read({ cursor: previous }), /página/i);
  for (const count of [1, 30, 100]) {
    const rows = Array.from({ length: count }, (_, i) => ({
      role: 'Edit', label: 'Mismo nombre', element_token: 's00000008:' + i, value: 'Valor ' + i,
    }));
    answers.get_window_state.structuredContent = fixture(2, 's00000008', rows);
    const found = await read({ query: 'Valor ' + (count - 1) });
    assert(found.elements.some((item) => item.value === 'Valor ' + (count - 1)) && JSON.stringify(found).length <= 6000,
      'el destino al final se conserva aun con etiquetas repetidas (' + count + ' controles)');
  }
  answers.get_window_state.structuredContent = fixture(2, 's00000009', [{ role: 'Edit', value: 'a'.repeat(12000) }]);
  const long = await read();
  assert(long.elements[0].value_truncated && long.projection_truncated && !long.elements[0].value,
    'un valor enorme no se muestra como si fuera una lectura completa');
  answers.get_window_state.structuredContent = fixture(1, 's00000010');
  await rejects(read(), /otra ventana/i);
}

function checkFixtureScope() {
  const { isFixtureRead } = require('./helpers/cua-model-read');
  const target = { pid: 11, window_id: 7 };
  const call = { name: 'cua_window_state', arguments: { ...target, query: 'Campo de prueba' } };
  assert(isFixtureRead([call], target), 'el piloto permite una lectura dirigida al campo del formulario B');
  const invalid = [{ window_id: 8 }, { pid: 9 }, { include_screenshot: true }, { query: '' },
    { query: ['Campo'] }, { cursor: 'next' }, { session: 'otra' }];
  assert(invalid.every((extra) => !isFixtureRead([{ ...call, arguments: { ...call.arguments, ...extra } }], target))
    && !isFixtureRead([call, call], target) && !isFixtureRead([{ ...call, name: 'cua_click' }], target),
  'el piloto bloquea otras ventanas, capturas, consultas amplias, parámetros ajenos y acciones adicionales');
}

async function main() {
  checkFixtureScope();
  process.env.ANTARES_TEST_SECRET_CANARY = 'secreto-canario';
  const specs = nativeToolSpecs().filter((spec) => spec.name.startsWith('cua_'));
  assert(specs.length === 15 && specs.every((spec) => spec.module === 'computer' && spec.kind === 'native'),
    'las 15 herramientas cua_ se registran como nativas del módulo Equipo');
  assert(specs.filter((spec) => !spec.gated).map((spec) => spec.name).sort().join()
    === 'cua_list_apps,cua_list_windows,cua_screen_size', 'solo listar ventanas, apps y pantalla se usa sin aprobación');
  const forbidden = ['session', 'target', 'scope', 'screenshot_out_file', 'capture_id'];
  assert(specs.every((spec) => forbidden.every((key) => !(key in spec.inputSchema.properties))),
    'los esquemas no exponen sesión, destino de escritorio, rutas de salida ni capturas ajenas');

  writeManifest('0'.repeat(64));
  let mismatch = null;
  try { await cua.run('cua_list_windows', {}); } catch (error) { mismatch = error.message; }
  assert(mismatch && mismatch.includes('no coincide con su manifest') && spawned.length === 0,
    'un binario que no coincide con su manifest no se ejecuta');
  writeManifest(crypto.createHash('sha256').update(fakeExe).digest('hex'));

  answers = { list_windows: { content: [{ type: 'text', text: 'Found 2 window(s).' }], structuredContent: {
    _legacy_windows: [], windows: [
      { window_id: 7, pid: 42, app_name: 'Notepad.exe', title: 'Notas - Bloc de notas', bounds: { x: 10, y: 20, width: 800, height: 600 } },
      { window_id: 8, pid: 42, app_name: 'Notepad.exe', title: '', bounds: { x: 0, y: 0, width: 1, height: 1 } },
    ] } } };
  const listed = await cua.run('cua_list_windows', { on_screen_only: true, screenshot_out_file: 'C:\\x.png' }, { sessionId: 'ab12cd' });
  const [daemon, proxy] = spawned;
  assert(daemon.args[0] === 'serve' && daemon.args[3] === '--no-overlay'
    && /^\\\\\.\\pipe\\antares-cua-[0-9a-f-]{36}$/.test(daemon.args[2]), 'el daemon arranca en un pipe con nombre aleatorio y sin overlay');
  assert(proxy.args[0] === 'mcp' && proxy.args[2] === daemon.args[2], 'el proxy MCP se conecta al pipe del daemon');
  const env = daemon.options.env;
  assert(env.CUA_DRIVER_RS_TELEMETRY_ENABLED === '0' && env.CUA_DRIVER_RS_UPDATE_CHECK === '0',
    'el driver arranca sin telemetría ni comprobación de actualizaciones');
  assert(!('ANTARES_TEST_SECRET_CANARY' in env) && !Object.values(env).some((value) => String(value).includes('secreto-canario')),
    'el driver no hereda secretos del entorno de Electron');
  const policy = fs.readFileSync(env.CUA_DRIVER_POLICY_FILE, 'utf8');
  assert(policy.includes('list_windows') && policy.includes('get_window_state') && !policy.includes('kill_app')
    && !policy.includes('clipboard'), 'la política del daemon solo admite las herramientas expuestas');
  assert(JSON.stringify(calls[0]) === JSON.stringify({ name: 'list_windows', arguments: { on_screen_only: true, session: 'antares-ab12cd' } }),
    'solo se reenvían los argumentos del esquema más la sesión de la conversación');
  assert(listed.windows.length === 2 && !('_legacy_windows' in listed), 'el resultado conserva las ventanas sin duplicados internos');

  answers.get_window_state = { content: [{ type: 'image', mimeType: 'image/png', data: Buffer.from('png').toString('base64') }],
    structuredContent: { pid: 42, window_id: 7, app_name: 'Notepad.exe', window_title: 'Notas - Bloc de notas',
      window_bounds: { x: 10, y: 20, width: 800, height: 600 }, tree_markdown: '# árbol',
      elements: [{ element_index: 0, element_token: 's00000001:0', role: 'Document', label: 'Editor de texto' }] } };
  const shots = path.join(tmp, 'user', 'drafts', 's1.screens');
  const state = await cua.run('cua_window_state', { pid: 42, window_id: 7, include_screenshot: true }, { sessionId: 's1', dir: shots });
  const stateArgs = calls.at(-1).arguments;
  assert(stateArgs.max_elements === 300 && stateArgs.max_image_dimension === 1280,
    'la lectura de ventana limita elementos y deja que el driver escale la captura');
  assert(!('tree_markdown' in state) && state.image.mime === 'image/jpeg' && fs.existsSync(state.image.path),
    'la captura se guarda como JPEG en los borradores y se omite el árbol en Markdown');
  assert(JSON.stringify(state.window_rect) === '[10,20,800,600]', 'el resultado indica el rectángulo de la ventana para el marco');

  const context = await nativeToolContext('cua_click', 's1', { pid: 42, window_id: 7, element_token: 's00000001:0' });
  assert(JSON.stringify(context.computer) === JSON.stringify(
    { app: 'Notepad.exe', window: 'Notas - Bloc de notas', element: 'Document «Editor de texto»' }),
  'la aprobación nombra la app, la ventana y el elemento');
  const unknown = cua.approvalContext('cua_click', { pid: 99, x: 1, y: 2 });
  assert(!('app' in unknown) && unknown.window.includes('99'), 'un pid sin leer no se presenta como app concedible');
  if (process.platform === 'win32') {
    assert(cua.approvalContext('cua_launch_app', { path: 'C:\\Windows\\notepad.exe' }).app === 'notepad.exe',
      'abrir una app nombra el ejecutable');
  } else {
    console.log('[SKIP] El nombre del ejecutable CUA se extrae de una ruta Win32');
  }
  const launchContext = cua.approvalContext('cua_launch_app', { path: 'C:\\Windows\\notepad.exe' });
  assert(launchContext.path === 'C:\\Windows\\notepad.exe'
    && cua.approvalContext('cua_launch_app', { path: 'C:\\temp\\notepad.exe' }).path === 'C:\\temp\\notepad.exe',
    'la aprobación de lanzar fija el ejecutable exacto, no solo su nombre');

  answers.list_windows = { content: [], structuredContent: { windows: [
    { window_id: 55, pid: 77, app_name: 'Calc.exe', title: 'Calculadora', bounds: { x: 0, y: 0, width: 10, height: 10 } },
  ] } };
  await cua.run('cua_list_windows', {}, { sessionId: 'conv-A' });
  assert(cua.approvalContext('cua_click', { window_id: 55 }, 'conv-A').app === 'Calc.exe',
    'la conversación A ve las ventanas que ella misma descubrió');
  assert(!('app' in cua.approvalContext('cua_click', { window_id: 55 }, 'conv-B')),
    'la conversación B no hereda las ventanas descubiertas por A');

  answers.list_windows.structuredContent.windows = listed.windows;
  answers.click = { content: [{ type: 'text', text: 'Clicked' }], structuredContent: { effect: 'suspected_noop', delivery: { mode: 'background' } } };
  const noop = await cua.run('cua_click', { pid: 42, window_id: 7, element_token: 's00000001:0' }, { sessionId: 's1' });
  assert(noop.effect === 'suspected_noop' && noop.note.includes('no la des por hecha'), 'un clic sin efecto avisa de que no está hecho');
  assert(!cua.approvalContext('cua_click', { window_id: 8 }, 's1').app,
    'revalidar el destino no incorpora otras ventanas a la sesión');
  answers.list_windows.structuredContent.windows = [listed.windows[0]];
  for (const effect of ['refused', 'suspected_noop', 'unverifiable']) {
    assert(toolFailure({ effect }), `el recibo ${effect} no cuenta como éxito`);
  }
  for (const effect of ['confirmed', 'applied']) {
    assert(!toolFailure({ effect }), `el recibo ${effect} sigue siendo válido`);
  }

  answers.type_text = { isError: true, content: [{ type: 'text', text: 'Stale element token' }], structuredContent: { code: 'stale' } };
  let failure = null;
  try { await cua.run('cua_type_text', { pid: 42, text: 'hola' }, { sessionId: 's1' }); } catch (error) { failure = error.message; }
  assert(failure === 'Stale element token (stale)', 'un error del driver llega al agente como error');

  let unavailable = null;
  try { await cua.run('cua_kill_app', { pid: 42 }); } catch (error) { unavailable = error.message; }
  assert(unavailable && unavailable.includes('no disponible'), 'una herramienta fuera del catálogo se rechaza');

  await testTargets();
  await testReads();
  cua.close();
  assert(daemon.killed && proxy.killed, 'cerrar detiene el daemon y el proxy');
  fs.rmSync(tmp, { recursive: true, force: true });
}

main().then(() => finish(), (err) => { console.error('[FAIL]', err); process.exit(1); });
