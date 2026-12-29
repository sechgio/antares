'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

const CATALOG = require('./agent-cua-tools.json');
const snapshots = require('./agent-cua-snapshots');
const { remember, targetWindow } = snapshots;
const CALL_TIMEOUT_MS = 60_000;
const START_TIMEOUT_MS = 15_000;
const SHOT_DIMENSION = 1280;
const DEFAULT_MAX_ELEMENTS = 300;
const KEEP_SCREENS = 12;
const TOOLS = new Map(CATALOG.tools.map((tool) => [tool.name, tool]));
const MISSING_DRIVER =
  'El driver de computer use no está instalado. Descarga el zip de cua-driver/manifest.json ' +
  'e instálalo con node scripts/prepare-cua-driver.js install <zip>';

let runtime = null;
let starting = null;

function driverDir() {
  return process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'cua-driver'))
    ? path.join(process.resourcesPath, 'cua-driver')
    : path.join(__dirname, '..', 'cua-driver');
}

function verifiedExecutable() {
  const dir = driverDir();
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  } catch {
    throw new Error(MISSING_DRIVER);
  }
  const bin = (manifest.binaries || []).find((entry) => entry.path === 'cua-driver.exe');
  const file = path.join(dir, 'cua-driver.exe');
  if (!bin || !fs.existsSync(file)) throw new Error(MISSING_DRIVER);
  const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (digest !== bin.sha256) throw new Error('El driver de computer use no coincide con su manifest; reinstálalo');
  return file;
}

function policyFile() {
  const { antaresUserData } = require('./canvas-assets');
  const file = path.join(antaresUserData('ai-agent'), 'cua-policy.yaml');
  const body = `allow:\n  tools: [${[...TOOLS.values()].map((tool) => tool.tool).join(', ')}]\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  if (fs.readFileSync(file, 'utf8') !== body)
    throw new Error('No se pudo preparar la política del driver de computer use');
  return file;
}

function driverEnv() {
  const inherited = {};
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'PATH',
    'PATHEXT',
    'COMSPEC',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
  ]) {
    if (typeof process.env[key] === 'string') inherited[key] = process.env[key];
  }
  return {
    ...inherited,
    CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
    CUA_DRIVER_RS_UPDATE_CHECK: '0',
    CUA_DRIVER_POLICY_FILE: policyFile(),
  };
}

function stop() {
  snapshots.clear();
  const current = runtime;
  runtime = null;
  if (!current) return;
  for (const { reject, timer } of current.pending.values()) {
    clearTimeout(timer);
    reject(Object.assign(new Error('El driver de computer use se detuvo'), { uncertain: true }));
  }
  current.pending.clear();
  for (const child of [current.proxy, current.daemon]) {
    try {
      child.kill();
    } catch { console.warn('No se pudo detener el proceso de control del escritorio.'); }
  }
}

function request(current, method, params, timeoutMs = CALL_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const id = current.next++;
    const timer = setTimeout(() => {
      current.pending.delete(id);
      reject(Object.assign(new Error('El driver de computer use no respondió a tiempo'), { uncertain: true }));
    }, timeoutMs);
    current.pending.set(id, { resolve, reject, timer });
    current.proxy.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

async function start() {
  const exe = verifiedExecutable();
  const env = driverEnv();
  const pipe = `\\\\.\\pipe\\antares-cua-${crypto.randomUUID()}`;
  const daemon = spawn(exe, ['serve', '--socket', pipe, '--no-overlay'], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('El driver de computer use no arrancó')), START_TIMEOUT_MS);
    let log = '';
    daemon.stderr.on('data', (chunk) => {
      log += String(chunk);
      if (log.includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    daemon.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('El driver de computer use terminó al arrancar'));
    });
    daemon.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  const proxy = spawn(exe, ['mcp', '--socket', pipe], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const current = { daemon, proxy, pending: new Map(), next: 1 };
  readline.createInterface({ input: proxy.stdout }).on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      console.warn('El controlador del escritorio envió un mensaje ilegible.');
      return;
    }
    const waiter = current.pending.get(message.id);
    if (!waiter) return;
    current.pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(String(message.error.message || 'Error del driver de computer use')));
    else waiter.resolve(message.result);
  });
  for (const child of [daemon, proxy])
    child.once('exit', () => {
      if (runtime === current) stop();
    });
  await request(
    current,
    'initialize',
    {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'antares', version: CATALOG.driverVersion },
    },
    START_TIMEOUT_MS,
  );
  proxy.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  return current;
}

async function ensureRuntime() {
  if (runtime) return runtime;
  if (!starting) {
    starting = start()
      .then((current) => {
        runtime = current;
        return current;
      })
      .finally(() => {
        starting = null;
      });
  }
  return starting;
}

function approvalContext(name, params = {}, sessionId = null) {
  if (name === 'cua_launch_app') {
    const app = String(params.path ? path.basename(String(params.path)) : params.name || '').trim();
    return app ? { app, ...(params.path ? { path: String(params.path) } : {}) } : {};
  }
  const win = targetWindow(params, sessionId);
  const info = {};
  if (win) {
    info.app = win.app;
    info.window = win.title;
  } else if (params.pid !== undefined) {
    info.window = `Proceso ${params.pid} (sin leer con cua_list_windows)`;
  }
  const element = win?.elements?.get(params.element_token);
  if (element) info.element = element.label ? `${element.role} «${element.label}»` : String(element.role || '');
  return info;
}

function saveShot(item, dir) {
  if (!dir) return null;
  const { nativeImage } = require('electron');
  const image = nativeImage.createFromBuffer(Buffer.from(String(item.data), 'base64'));
  if (image.isEmpty()) return null;
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `cua-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.jpg`);
  fs.writeFileSync(target, image.toJPEG(70));
  const old = fs
    .readdirSync(dir)
    .filter((file) => file.startsWith('cua-'))
    .sort()
    .slice(0, -KEEP_SCREENS);
  for (const file of old) fs.rmSync(path.join(dir, file), { force: true });
  const { width, height } = image.getSize();
  return { path: target, mime: 'image/jpeg', width, height };
}

function shape(tool, result, dir) {
  const structured =
    result.structuredContent && typeof result.structuredContent === 'object' ? { ...result.structuredContent } : null;
  const text = (result.content || [])
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n')
    .trim();
  if (result.isError) {
    const code = structured && structured.code ? ` (${structured.code})` : '';
    throw new Error(`${text || 'El driver rechazó la acción'}${code}`);
  }
  const out = structured || {};
  delete out.tree_markdown;
  delete out._legacy_windows;
  if (!structured && text) out.summary = text;
  const shot = (result.content || []).find((item) => item.type === 'image' && item.data);
  if (shot) {
    const image = saveShot(shot, dir);
    if (image) out.image = image;
  }
  if (out.effect === 'refused') {
    out.note = 'Acción rechazada. Detente y comunica el motivo. No intentes otra vía.';
  } else if (out.effect === 'suspected_noop') {
    out.note = 'La acción podría no haber surtido efecto: no la des por hecha. Verifica la misma ventana antes de continuar.';
  } else if (out.effect === 'unverifiable') {
    out.note = 'El driver no pudo comprobar el efecto: lee la ventana y describe lo que ves, no lo que enviaste.';
  }
  return out;
}

function driverArgs(spec, params, sessionId, win) {
  const args = {};
  for (const key of Object.keys(spec.inputSchema.properties)) {
    if (params[key] !== undefined) args[key] = params[key];
  }
  if (spec.tool === 'get_window_state') {
    args.include_screenshot ??= false;
    args.max_elements ??= DEFAULT_MAX_ELEMENTS;
    args.max_image_dimension = SHOT_DIMENSION;
    if (win?.timedOut) args.timeout_ms = 5000;
    snapshots.invalidate(win);
  }
  if (sessionId) {
    const key = String(sessionId);
    const id = /^[a-zA-Z0-9]{1,24}$/.test(key) ? key : crypto.createHash('sha256').update(key).digest('hex').slice(0, 28);
    args.session = `antares-${id}`;
  }
  return args;
}

async function verifyTarget(current, args, win, sessionId) {
  if (!win) throw new Error('Identifica la ventana con cua_list_windows antes de actuar.');
  const response = await request(current, 'tools/call', {
    name: 'list_windows', arguments: { pid: win.pid, session: args.session },
  }).catch((error) => {
    throw new Error('No se pudo revalidar la ventana. No se envió la acción.', { cause: error });
  });
  const { windows, ...metadata } = shape('list_windows', response, null);
  remember('list_windows', { pid: win.pid }, metadata, sessionId);
  const rows = windows || [];
  const row = rows.find((item) => item.window_id === win.id);
  if (!snapshots.sameWindow(win, row || {}) || targetWindow(args, sessionId) !== win) {
    snapshots.invalidate(win);
    throw new Error('La ventana cambió. Vuelve a identificarla y solicita una nueva aprobación.');
  }
  if (!args.element_token && args.window_id === undefined && rows.length !== 1) {
    throw new Error('Hay varias ventanas. Indica window_id o un element_token vigente.');
  }
  args.pid = win.pid;
  snapshots.dropPage(win);
}

function annotateTarget(out, win, control, tool) {
  if (!win) return;
  out.pid ??= win.pid;
  out.window_id ??= win.id;
  if (win.bounds) out.window_rect = [win.bounds.x, win.bounds.y, win.bounds.width, win.bounds.height];
  if (tool !== 'set_value' && tool !== 'type_text') return;
  if (!control?.label) return;
  const fields = { target_label: control.label, target_role: control.role };
  if (JSON.stringify({ ...out, ...fields }).length <= 6000) Object.assign(out, fields);
}

async function deliver(current, spec, args, win, dir) {
  try {
    const result = await request(current, 'tools/call', { name: spec.tool, arguments: args });
    const out = shape(spec.tool, result || {}, dir);
    if (win && spec.tool !== 'get_window_state' &&
        ((out.pid !== undefined && out.pid !== win.pid) || (out.window_id !== undefined && out.window_id !== win.id))) {
      throw Object.assign(new Error('No se pudo confirmar la ventana de destino. Comprueba el resultado antes de continuar.'), { uncertain: true });
    }
    return out;
  } catch (error) {
    const input = args.text || args.value;
    if (input && error.message.includes(input)) error.message = 'El controlador rechazó la escritura.';
    if (error.uncertain && win) error.computerTarget = { pid: win.pid, window_id: win.id };
    if (args.element_token || error.uncertain) snapshots.invalidate(win);
    throw error;
  }
}

function checkReadTarget(out, args) {
  if (out.pid !== args.pid || out.window_id !== args.window_id) {
    throw new Error('El controlador respondió por otra ventana. Actualiza cua_list_windows.');
  }
  if (!Array.isArray(out.elements)) {
    throw new Error('El controlador no devolvió el árbol de accesibilidad de la ventana.');
  }
}

function checkControl(win, args, control) {
  if (control && win.elements?.get(args.element_token) !== control) {
    throw new Error('El control cambió durante la comprobación. Solicita una nueva aprobación.');
  }
}

async function run(name, params = {}, { sessionId, dir } = {}) {
  const spec = TOOLS.get(name);
  if (!spec) throw new Error(`Herramienta no disponible para el agente: ${name}`);
  const read = name === 'cua_window_state';
  const win = spec.gated ? targetWindow(params, sessionId) : null;
  if (read && params.cursor !== undefined) return snapshots.readPage(win, params);
  const control = win?.elements?.get(params.element_token);
  const current = await ensureRuntime();
  const args = driverArgs(spec, params, sessionId, win);
  if (spec.gated && !['get_window_state', 'launch_app'].includes(spec.tool)) await verifyTarget(current, args, win, sessionId);
  checkControl(win, args, control);
  const out = await deliver(current, spec, args, win, dir);
  if (read) checkReadTarget(out, args);
  const target = remember(spec.tool, args, out, sessionId) || win;
  annotateTarget(out, target, control, spec.tool);
  return read ? snapshots.projectRead(target, out, args.query) : out;
}

function close() {
  stop();
}

module.exports = { TOOLS, run, approvalContext, remember, close, driverEnv, verifiedExecutable };
