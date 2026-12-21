'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { rejects } = require('node:assert/strict');
const { createInterface } = require('node:readline');
const { recordComputerResult } = require('../electron/agent-computer-evidence');
const { completeObservation, incompleteOutputPlan } = require('../electron/agent-output-evidence');
const { assert, finish, stubModule } = require('./helpers/harness');

if (process.env.ANTARES_CUA_REAL !== '1' || process.platform !== 'win32') {
  console.log('Prueba real de cua-driver omitida (define ANTARES_CUA_REAL=1 en Windows con el driver instalado).');
  finish();
  return;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-cua-real-'));
stubModule('electron/canvas-assets.js', { antaresUserData: (...parts) => path.join(tmp, ...parts) });
const cua = require('../electron/agent-cua');
const catalog = require('../electron/agent-cua-tools.json');

const token = `antares-cua-${crypto.randomUUID().slice(0, 8)}`;
const FORM = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -Path $env:CUA_FIXTURE -ReferencedAssemblies System.Windows.Forms,System.Drawing',
  '[CuaForm]::Run($env:CUA_FOLDER, $env:CUA_TITLE, [int]$env:CUA_MONITOR)',
].join('; ');
const options = { sessionId: 'prueba' };
const text = 'hola desde cua';

async function rawTools() {
  const exe = cua.verifiedExecutable();
  const listed = await new Promise((resolve, reject) => {
    const child = spawn(exe, ['list-tools'], {
      windowsHide: true,
      env: cua.driverEnv(),
    });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`No se pudo listar el catálogo (${code})`));
    });
  });
  return new Set(
    listed
      .split(/\r?\n/)
      .map((line) => line.split(':')[0].trim())
      .filter(Boolean),
  );
}

async function ready(lines, form) {
  const signal = AbortSignal.timeout(120_000);
  const [line] = await Promise.race([
    once(lines, 'line', { signal }),
    once(form, 'exit', { signal }).then(([code]) => {
      throw new Error(`El formulario se cerró antes de tiempo (${code})`);
    }),
  ]);
  const values = line.split(' ').map(Number);
  if (!values.every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error('Identidad de formulario inválida');
  return values;
}

async function read(form, target, name, query = 'Campo') {
  if (form.exitCode !== null || target.pid !== form.pid) throw new Error('Se perdió el proceso de prueba');
  const state = await cua.run('cua_window_state', { ...target, query, include_screenshot: false }, options);
  const fields = state.elements.filter((element) => /edit/i.test(element.role));
  const field = fields[0];
  if (
    fields.length !== 1 ||
    !field?.element_token ||
    field.label !== 'Campo de prueba' ||
    state.window_title !== token + '-' + name ||
    form.exitCode !== null
  ) {
    throw new Error('No se confirmó la identidad del campo de prueba');
  }
  return { state, field };
}

async function runScreen(index) {
  const root = fs.mkdtempSync(path.join(tmp, 'screen-'));
  const form = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Sta', '-Command', FORM], {
    windowsHide: false,
    env: {
      ...cua.driverEnv(),
      CUA_FIXTURE: path.join(__dirname, 'helpers', 'cua-winforms.cs'),
      CUA_FOLDER: root,
      CUA_TITLE: token,
      CUA_MONITOR: String(index),
    },
  });
  const lines = createInterface({ input: form.stdout });
  form.stderr.pipe(process.stderr);
  try {
    const [count, width, height, dpi, a, b, original] = await ready(lines, form);
    if (!original || a === b) throw new Error('Faltan ventanas del piloto');
    console.log(`Pantalla ${index + 1}/${count} · ${width}×${height} · ${dpi} DPI`);
    const target = { pid: form.pid, window_id: b };
    const other = { pid: form.pid, window_id: a };
    const saved = (name) => fs.readFileSync(path.join(root, name + '.txt'), 'utf8');
    let found = false;
    for (let i = 0; i < 40 && !found; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (form.exitCode !== null) throw new Error('Se cerró la ventana de prueba');
      const listed = await cua.run('cua_list_windows', { pid: form.pid, on_screen_only: true }, options);
      found = [a, b].every((hwnd, j) =>
        listed.windows.some(
          (item) => item.pid === form.pid && item.window_id === hwnd && item.title === token + '-' + 'AB'[j],
        ),
      );
    }
    if (!found) throw new Error('No se identificaron las dos ventanas de prueba');
    assert(found, 'cua_list_windows distingue los dos formularios del mismo proceso');
    const { field } = await read(form, target, 'B');
    assert(field.element_token && !field.value && saved('B') === '', 'B empieza vacío y tiene un token de control');
    const write = { ...target, element_token: field.element_token, text, delivery_mode: 'background' };
    const typed = await cua.run('cua_type_text', write, options);
    assert(
      ['confirmed', 'applied'].includes(typed.effect) && typed.delivery?.mode === 'background',
      `cua_type_text escribe en segundo plano y confirma el efecto (${typed.effect})`,
    );
    const turn = {};
    const done = [{ status: 'done' }];
    recordComputerResult(turn, 'cua_type_text', write, typed);
    assert(!!incompleteOutputPlan(done, turn), 'el plan sigue abierto hasta releer el campo');
    const { state: first } = await read(form, other, 'A');
    recordComputerResult(turn, 'cua_window_state', other, first);
    assert(!!incompleteOutputPlan(done, turn), 'leer A no confirma la escritura en B');
    assert(saved('A') === 'intacto' && saved('B') === text, 'solo B guarda el texto exacto en disco');
    if (index === 0 && process.argv.includes('--models')) {
      const passed = await require('./helpers/cua-model-read').verifyModels({
        target,
        other,
        expected: text,
        read: (query) => read(form, target, 'B', query),
      });
      assert(passed, 'ambos modelos identifican y leen el campo B sin capturas');
    }

    const recreated = ready(lines, form);
    fs.writeFileSync(path.join(root, 'recreate'), '');
    const [replacement] = await recreated;
    assert(replacement !== original, 'WinForms recreó el control con un identificador nuevo');
    const { state: after, field: fresh } = await read(form, target, 'B');
    assert(fresh.value === text, 'el nuevo campo recupera el valor guardado en B');
    await rejects(cua.run('cua_type_text', write, options), /control.*ventana/i);
    const content = [{ type: 'text', text: JSON.stringify(after) }];
    assert(completeObservation(cua.TOOLS.get('cua_window_state'), { content }), 'el árbol sin imagen aporta evidencia');
    recordComputerResult(turn, 'cua_window_state', target, after);
    assert(!incompleteOutputPlan(done, turn), 'la lectura del campo en la misma ventana permite cerrar el plan');

    const undo = { ...target, element_token: fresh.element_token, value: '', delivery_mode: 'background' };
    const reset = await cua.run('cua_set_value', undo, options);
    recordComputerResult(turn, 'cua_set_value', undo, reset);
    assert(
      reset.effect === 'unverifiable' && reset.delivery?.mode === 'unknown' && !!incompleteOutputPlan(done, turn),
      'el controlador no confirma el vaciado y el plan sigue abierto',
    );
    const restored = await read(form, target, 'B');
    const untouched = await read(form, other, 'A');
    recordComputerResult(turn, 'cua_window_state', target, restored.state);
    assert(
      !!incompleteOutputPlan(done, turn) === (restored.field.value == null),
      'para cerrar el plan hace falta un valor explícito tras vaciar el campo',
    );
    assert(!fs.existsSync(path.join(root, 'B.txt.focused')), 'B se editó y se restauró sin recibir el foco');
    assert(!restored.field.value && saved('B') === '', 'B vuelve al valor inicial en la interfaz y en disco');
    assert(untouched.field.value === 'intacto' && saved('A') === 'intacto', 'A sigue intacto tras la reversión');
    return count;
  } finally {
    lines.close();
    form.kill();
  }
}

async function main() {
  try {
    const available = await rawTools();
    assert(
      catalog.tools.every((tool) => available.has(tool.tool)),
      'cada herramienta del catálogo existe en el binario instalado',
    );
    const count = await runScreen(0);
    for (let index = 1; index < count; index += 1) {
      if ((await runScreen(index)) !== count) throw new Error('Cambió el número de pantallas durante el piloto');
    }
  } finally {
    cua.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(
  () => finish(),
  (err) => {
    console.error('[FAIL]', err);
    process.exit(1);
  },
);
