'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function launch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antares-browser-real-'));
  try {
    const env = {
      ...process.env,
      APPDATA: dir,
      LOCALAPPDATA: dir,
      HOME: dir,
      USERPROFILE: dir,
      ANTARES_BROWSER_DIR: dir,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawnSync(
      require('electron'),
      [__filename, '--user-data-dir=' + dir, '--disable-background-networking', '--disable-component-update'],
      { env, stdio: 'inherit', timeout: 300_000, windowsHide: true },
    );
    if (child.error) throw child.error;
    assert.equal(child.status, 0, 'El piloto de navegador no terminó correctamente');
  } finally {
    assert.equal(path.dirname(dir), path.normalize(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('antares-browser-real-'));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

const origin = 'https://pilot.invalid';
const form = `<!DOCTYPE html><html lang="es">
<meta charset="utf-8">
<style>input, select, button, iframe {display:block;margin:12px} dialog {position:fixed;inset:0}</style>
<form><input aria-label="Original" value="Sin cambios"></form>
<form id="edit">
  <input aria-label="Nombre" name="first" value="Inicial">
  <input aria-label="Ciudad" name="city">
  <select name="kind" aria-label="Tipo"><option>A</option><option>B</option></select>
  <button id="submitter">Enviar</button><button type="reset">Restaurar</button>
</form>
<iframe srcdoc="<button onclick='this.textContent=&quot;Validado&quot;'>Validar</button>"></iframe>
<dialog id="modal"><button onclick="this.parentElement.close()">Cerrar</button></dialog>
<output></output>
<script>
  const editor = document.querySelector('#edit');
  const submitter = document.querySelector('#submitter');
  const statusNode = document.querySelector('output');
  editor.addEventListener('submit', async event => {
    event.preventDefault();
    statusNode.textContent = 'Pendiente';
    const body = JSON.stringify(Object.fromEntries(new FormData(editor)));
    const reply = await fetch('/submit', {method:'POST', body});
    statusNode.textContent = reply.ok ? 'Recibido' : 'Error';
  });
  editor.addEventListener('reset', () => {statusNode.textContent = '';});
</script></html>`;

function installFixture(session) {
  const received = [];
  const reply = Promise.withResolvers();
  const submitted = Promise.withResolvers();
  session.protocol.handle('https', async (request) => {
    if (request.url === origin + '/' && request.method === 'GET') {
      return new Response(form, { headers: { 'content-type': 'text/html;charset=utf-8' } });
    }
    if (request.url !== origin + '/submit' || request.method !== 'POST') return new Response(null, { status: 403 });
    received.push(await request.json());
    submitted.resolve();
    await reply.promise;
    return new Response('OK');
  });
  return { received, submitted: submitted.promise, release: reply.resolve };
}

function reference(lines, label) {
  const matching = lines.filter((line) => line.includes('«' + label + '»'));
  assert.equal(matching.length, 1, 'La lectura debe identificar un único control de prueba: ' + label);
  return matching[0].split(' ')[0];
}

async function formPilot({ run, inspect, approve, setControl }, server) {
  const read = () => run('web_read');
  let context = await approve();
  const act = (tool, params) => run(tool, params, { approvedContext: context });
  const click = (ref) => act('web_click', { ref });
  const values = () =>
    inspect(`({ original:document.forms[0].elements[0].value,
    ...Object.fromEntries(new FormData(document.forms[1])) })`);
  const initial = { original: 'Sin cambios', first: 'Inicial', city: '', kind: 'A' };
  assert.deepEqual(await values(), initial);
  let page = await read();
  const ref = (name) => reference(page.elements, name);
  assert.equal(page.page_time_origin, context.page_time_origin);
  assert.equal(await inspect('window[Symbol.for("antares.nodes")] === undefined'), true);
  const submit = ref('Enviar');
  await inspect('document.querySelector("#modal").showModal()');
  await assert.rejects(click(submit), { code: 'COVERED' });
  page = await read();
  await click(ref('Cerrar'));
  assert.equal(await inspect('document.querySelector("#modal").open'), false);
  await inspect(`const duplicate = submitter.cloneNode(true);
    duplicate.id = 'copy'; duplicate.textContent = 'Copia'; submitter.before(duplicate)`);
  await assert.rejects(click(submit), /elemento|cambió/);
  page = await read();
  assert.notEqual(ref('Copia'), submit);
  assert.equal(ref('Enviar'), submit);
  await inspect('duplicate.remove()');
  await click(ref('Validar'));
  assert.equal((await run('web_wait', { text: 'Validado', timeout_ms: 1500 })).met, true);
  assert.equal(await inspect('document.querySelector("iframe").contentDocument.body.innerText'), 'Validado');
  const fill = () =>
    act('web_fill', {
      fields: [
        { ref: ref('Nombre'), text: 'Ana' },
        { ref: ref('Ciudad'), text: 'Lima' },
      ],
    });
  await inspect(`editor.elements.first.addEventListener('input', () => {
    editor.elements.city.type = 'password';
  }, {once:true})`);
  await assert.rejects(fill(), { code: 'SECRET_FIELD', uncertain: true, page_time_origin: context.page_time_origin });
  assert.deepEqual(await values(), { ...initial, first: 'Ana' });
  await inspect("editor.elements.city.type = 'text'");
  page = await read();
  await click(ref('Restaurar'));
  assert.deepEqual(await values(), initial);
  assert.equal((await fill()).confirmed.length, 2);
  await act('web_select', { ref: ref('Tipo'), values: ['B'] });
  const expected = { first: 'Ana', city: 'Lima', kind: 'B' };
  assert.deepEqual(await values(), { original: initial.original, ...expected });
  setControl(true);
  await assert.rejects(click(submit), { code: 'USER_CONTROL' });
  setControl(false);
  await assert.rejects(click(submit), { code: 'PAGE_CHANGED' });
  assert.equal(server.received.length, 0);
  const previous = context;
  page = await read();
  context = await approve();
  assert.notEqual(context.page_control_epoch, previous.page_control_epoch);
  assert.equal(context.page_time_origin, page.page_time_origin);
  assert.equal(context.page_url, origin + '/');
  await click(ref('Enviar'));
  const deadline = Promise.withResolvers();
  const timer = setTimeout(() => deadline.reject(new Error('El formulario no llegó al receptor de prueba')), 10_000);
  try {
    await Promise.race([server.submitted, deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
  assert.deepEqual(server.received, [expected]);
  const controller = new AbortController();
  const waiting = run('web_wait', { text: 'Recibido', timeout_ms: 5000 }, { signal: controller.signal });
  const abort = setTimeout(() => controller.abort(), 100);
  try {
    await assert.rejects(waiting, { name: 'AbortError' });
    assert.equal(await inspect('statusNode.textContent'), 'Pendiente');
  } finally {
    clearTimeout(abort);
    server.release();
  }
  assert.equal((await run('web_wait', { text: 'Recibido', timeout_ms: 3000 })).met, true);
  await click(ref('Restaurar'));
  assert.deepEqual(await values(), initial);
  assert.deepEqual(server.received, [expected]);
  console.log('Formulario verificado. Un envío, cero duplicados, valores iniciales restaurados.');
}

async function panelPilot({ run, inspect, approve }) {
  await inspect(`document.body.replaceChildren();
    const panel = document.createElement('main');
    document.body.append(panel);
    const hits = [];
    panel.addEventListener('click', event => hits.push(Array.prototype.indexOf.call(panel.children, event.target)));
    const makeButton = i => {
      const button = document.createElement('button');
      button.textContent = 'Control ' + i;
      return button;
    };`);
  for (const count of [30, 180, 1000, 10000]) {
    const started = performance.now();
    const timing = await inspect(`(() => {
      const start = performance.now();
      panel.replaceChildren(...Array.from({length:${count}}, (_, i) => makeButton(i)));
      hits.length = 0;
      const built = performance.now();
      panel.lastElementChild.getBoundingClientRect();
      return { build_ms: Math.round(built - start), layout_ms: Math.round(performance.now() - built) };
    })()`);
    const positions = [0, Math.floor(count / 2), count - 1];
    const durations = [];
    const absent = [];
    const recreated = [];
    for (const index of positions) {
      const text = 'Control ' + index;
      const find = async (samples) => {
        const start = performance.now();
        const { matches } = await run('web_find', { role: 'button', text, exact: true });
        samples.push(Math.round(performance.now() - start));
        return matches;
      };
      const old = reference(await find(durations), text);
      if (index === 0) timing.first_result_ms = Math.round(performance.now() - started);
      const approvedContext = await approve();
      const click = (ref) => run('web_click', { ref }, { approvedContext });
      await inspect(`panel.children[${index}].remove()`);
      assert.deepEqual(await find(absent), []);
      await assert.rejects(click(old), /elemento|cambió/);
      await inspect(`panel.insertBefore(makeButton(${index}), panel.children[${index}] || null); void 0`);
      await assert.rejects(click(old), /elemento|cambió/);
      const fresh = reference(await find(recreated), text);
      assert.notEqual(fresh, old);
      await click(fresh);
      assert.deepEqual(await inspect('hits.slice()'), positions.slice(0, durations.length));
    }
    console.log(
      JSON.stringify({
        controls: count,
        positions,
        ...timing,
        find_ms: durations,
        absent_ms: absent,
        recreated_ms: recreated,
        total_ms: Math.round(performance.now() - started),
        verified_clicks: 3,
        stale_blocked: 6,
      }),
    );
  }
}

async function labelPilot({ inspect, run }) {
  await inspect(`(() => {
    const label = document.createElement('label');
    label.htmlFor = 'destination';
    label.textContent = 'Destino reservado';
    const controls = Array.from({length: 18000}, (_, i) => makeButton(i));
    controls[9000].id = label.htmlFor;
    panel.replaceChildren(label, ...controls);
    panel.lastElementChild.getBoundingClientRect();
  })()`);
  const lookup = async (text) => {
    const start = performance.now();
    const page = await run('web_find', { role: 'button', text, exact: true });
    assert.equal(page.visible_label, text);
    assert.equal(page.matches.length, 1);
    return Math.round(performance.now() - start);
  };
  const named = await lookup('Destino reservado');
  await inspect("panel.querySelector('label').htmlFor = 'missing'");
  const renamed = await lookup('Control 9000');
  console.log(JSON.stringify({ labelled_controls: 18000, named_ms: named, detached_ms: renamed }));
}

async function exercise(BrowserWindow) {
  const tabs = require('../electron/agent-browser-tabs');
  const { run } = require('../electron/agent-browser-tools');
  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 760,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      partition: 'antares-browser-pilot',
    },
  });
  const contents = win.webContents;
  const server = installFixture(contents.session);
  const agent = {
    run,
    inspect: (code) => contents.executeJavaScript(code),
    approve: () => tabs.approvalContext(contents),
    setControl: (held) => tabs.setUserControl(held, tabs.AGENT_TAB),
  };
  try {
    tabs.tabEntry(tabs.AGENT_TAB).view = win;
    require('../electron/agent-browser-diagnostics').observeDiagnostics(contents);
    await win.loadURL(origin + '/');
    await formPilot(agent, server);
    await panelPilot(agent);
    await labelPilot(agent);
    assert.equal(server.received.length, 1);
    console.log('Piloto completado en Electron ' + process.versions.electron);
  } finally {
    server.release();
    tabs.tabs.delete(tabs.AGENT_TAB);
    contents.session.protocol.unhandle('https');
    win.destroy();
  }
}

if (process.versions.electron) {
  const { app, BrowserWindow } = require('electron');
  const profile = process.env.ANTARES_BROWSER_DIR;
  assert(profile && path.basename(profile).startsWith('antares-browser-real-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.disableHardwareAcceleration();
  app
    .whenReady()
    .then(() => exercise(BrowserWindow))
    .then(
      () => app.exit(0),
      (error) => {
        console.error(error);
        app.exit(1);
      },
    );
} else if (process.argv.includes('--real') || process.env.ANTARES_BROWSER_REAL === '1') {
  launch();
} else {
  console.log('Piloto omitido. Para ejecutarlo usa node tests/test-agent-browser-real.js --real');
}
