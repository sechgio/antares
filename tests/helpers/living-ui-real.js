'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const cases = [
  {
    title: 'Valorización C.S SJL',
    demo: true,
    allow_send: true,
    html:
      '<div style="display:grid;gap:16px;font-variant-numeric:tabular-nums">' +
      '<div><div style="color:var(--page-muted)">332 / 40 · Máquina de balde</div>' +
      '<output id="total" style="font-size:26px;font-weight:600"></output></div>' +
      '<div class="page-filters">' +
      '<label><span>Metrado <strong id="metrado" style="float:right"></strong></span><input id="ml" type="range" max="300"></label>' +
      '<label><span>Precio unitario <strong id="precio" style="float:right"></strong></span><input id="price" type="range" max="30"></label>' +
      '</div></div>',
    script: `
      const ml = document.querySelector('#ml'), price = document.querySelector('#price');
      ml.value = AntaresPage.state.ml ?? 120;
      price.value = AntaresPage.state.price ?? 10;
      function render() {
        document.querySelector('#metrado').textContent = ml.value + ' ML';
        document.querySelector('#precio').textContent = 'S/ ' + price.value;
        document.querySelector('#total').textContent = 'S/ ' + (ml.value * price.value).toLocaleString('en-US');
        AntaresPage.setState({ml:+ml.value,price:+price.value});
      }
      document.addEventListener('input',render); render();`,
  },
  {
    title: 'CUADRO de OT',
    spreadsheet_path: 'OT.xlsx',
    html:
      '<label>Distrito <select><option>Todos</option><option>San Juan de Lurigancho</option></select></label>' +
      '<table><tbody></tbody></table><div id="chart"></div>',
    script: `
      const select = document.querySelector('select');
      select.value = AntaresPage.state.zone ?? 'Todos';
      function render() {
        const rows = AntaresPage.rows.filter(r => !select.selectedIndex || r.Distrito === select.value);
        const body = document.querySelector('tbody'); body.replaceChildren();
        const totals = new Map();
        for(const r of rows) {
          body.insertRow().insertCell().textContent = r.OT;
          totals.set(r.Distrito, (totals.get(r.Distrito) || 0) + Number(r.ML));
        }
        AntaresPage.chart(document.querySelector('#chart'), {type:'bar',title:'ML por distrito',
          labels:[...totals.keys()], series:[{name:'ML',data:[...totals.values()]}]});
        AntaresPage.setState({zone:select.value});
      }
      select.addEventListener('change', render); render();`,
  },
  {
    title: 'Panel fotográfico CONSORCIO SOL',
    demo: true,
    html:
      '<label><input id="filter" type="checkbox">Solo incompletas</label><output></output>' +
      [1, 2, 3].map((i) => '<label><input type="checkbox" class="photo">SGIO_' + i + '</label>').join(''),
    script: `
      const filter = document.querySelector('#filter'), photos = [...document.querySelectorAll('.photo')];
      photos.forEach((el,i) => el.checked = !!AntaresPage.state.done?.[i]);
      filter.checked = !!AntaresPage.state.filter;
      function render(){
        photos.forEach(el => el.parentNode.hidden = filter.checked && el.checked);
        document.querySelector('output').textContent = photos.filter(el => el.checked).length + '/3';
        AntaresPage.setState({filter:filter.checked, done:photos.map(el=>el.checked)});
      }
      document.addEventListener('change', render); render();`,
  },
];

function backend(dir, input) {
  const python = path.resolve('.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const script = `
import json, sys
from pathlib import Path
from backend.core.agent import agent, agent_tools, artifacts
store = agent.AgentStore(Path(sys.argv[1]) / "living")
args = json.load(sys.stdin)
if isinstance(args, list):
    import openpyxl
    book = openpyxl.Workbook()
    for row in [["OT","Distrito","ML"], ["OT1","San Juan de Lurigancho",120], ["OT2","Ate",30]]:
        book.active.append(row)
    root = store.workspace_dir("s1")
    root.mkdir(parents=True, exist_ok=True)
    book.save(root / "OT.xlsx")
    for i, params in enumerate(args):
        panel = agent_tools.run("living_ui_render", params, store, "s1")["panel"]
        store.add_panel("s1", str(i), str(i), panel)
    result = store.panels_for("s1")
else:
    result = artifacts.action(store, "s1", args)
print(json.dumps(result))`;
  return JSON.parse(
    execFileSync(python, ['-X', 'utf8', '-c', script, dir], { input: JSON.stringify(input), windowsHide: true }),
  );
}

function prepare(dir) {
  const panels = backend(dir, cases);
  const contents = `
    import {createRoot} from 'react-dom/client';
    import {ToastProvider} from './hooks/useToast';
    import {AssistantTurn} from './components/agent/AgentTimeline';
    import {LivingHost} from './components/agent/LivingUiCard';
    import {agentApi} from './api/agentApi';
    const root = createRoot(document.querySelector('main'));
    const panels = ${JSON.stringify(panels)};
    const host = {saved: () => {window.saved = true}, send: async (session, text) => (await agentApi.agentMessageSend(session,text,crypto.randomUUID())).accepted};
    window.showCard = (index, compact) => {
      const panel = panels[index];
      const messages = [{role:'assistant',ts:1,content:'',tool_calls:[{id:panel.id,name:'living_ui_render',params:{},status:'done'}]},
        {role:'assistant',ts:2,content:'Resultado'}];
      root.render(<ToastProvider><LivingHost.Provider value={host}><AssistantTurn compact={compact} messages={messages}
        panels={[panel]} sessionId="s1" onPanelRespond={()=>{}} /></LivingHost.Provider></ToastProvider>);
    };
    window.showCard(0,false);`;
  require('esbuild').buildSync({
    stdin: { contents, resolveDir: path.resolve('frontend/src'), loader: 'tsx' },
    bundle: true,
    jsx: 'automatic',
    outfile: path.join(dir, 'host.js'),
    banner: { js: 'const emptyGlob = () => ({});' },
    define: { 'import.meta.glob': 'emptyGlob', 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    loader: { '.woff2': 'empty', '.css': 'empty' },
  });
  fs.writeFileSync(
    path.join(dir, 'host.html'),
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
    content="default-src 'self'; script-src 'self'; frame-src antares-page: http://127.0.0.1:*; style-src 'unsafe-inline'">
    <main></main><script src="host.js"></script>`,
  );
  fs.writeFileSync(
    path.join(dir, 'host-preload.js'),
    `const {contextBridge,ipcRenderer}=require('electron');
    if(process.isMainFrame) contextBridge.exposeInMainWorld('electronAPI',{invoke:(...args)=>ipcRenderer.invoke('living-test',...args)});`,
  );
}

async function modelProbe(dir) {
  const runtime = require('../../electron/agent-runtime');
  const { MemoryStorage } = await import('@earendil-works/pi-durable');
  const { fauxAssistantMessage, fauxProvider } = await import('@earendil-works/pi-ai');
  const provider = fauxProvider();
  let calls = 0;
  provider.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage('Recibido');
    },
  ]);
  const bridge = async (method) => {
    switch (method) {
      case 'agent_internal_provider':
        return { provider: 'faux', default_model: 'faux-1' };
      case 'agent_internal_tools':
        return { tools: [] };
      case 'agent_internal_approvals_pending':
        return { approvals: [] };
      case 'agent_internal_artifacts':
        return { artifacts: [], questions: [], context: { files: [], accounts: [] } };
      case 'agent_internal_memory_context':
        return { context: '', items: [] };
      case 'agent_internal_memory_revision':
        return { revision: 0 };
      case 'agent_internal_activity':
        return { attention: {} };
      case 'agent_internal_effects':
        return { dispatches: [] };
      case 'agent_internal_profile_usage':
        return { tokens: 0 };
      case 'agent_internal_memory_capture_input':
      case 'agent_internal_profile_usage_record':
        return {};
      default:
        throw new Error('Solicitud inesperada: ' + method);
    }
  };
  await runtime.open({ dir: path.join(dir, 'probe'), storage: new MemoryStorage(), bridge, skipImport: true });
  runtime._internal._providerOverrides.set('faux', provider.provider);
  const { session } = await runtime.handlers.agent_session_create({ provider: 'faux', model: 'faux-1' });
  return {
    count: () => calls,
    send: (args) => runtime.handlers.agent_message_send({ ...args, session_id: session.id }),
    close: () => runtime.shutdown(),
  };
}

async function verify(dir, restart) {
  const { BrowserWindow, ipcMain } = require('electron');
  const win = new BrowserWindow({
    show: false,
    width: 980,
    webPreferences: { preload: path.join(dir, 'host-preload.js'), backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.session.enableNetworkEmulation({ offline: true });
  require('../../electron/agent-living-ui').protect(wc);
  let denied = false;
  wc.on('will-frame-navigate', (event) => {
    if (event.url.endsWith('/blocked')) denied = event.defaultPrevented;
  });
  const messages = [];
  const model = await modelProbe(dir);
  ipcMain.handle('living-test', async (event, method, args) => {
    assert.equal(event.senderFrame, wc.mainFrame);
    if (method === 'agent_message_send') {
      messages.push(args.content);
      return model.send(args);
    }
    assert.equal(method, 'agent_artifact_action');
    if (args.action === 'save_living_ui') {
      const { artifact } = backend(dir, args);
      const { page } = backend(dir, { action: 'file', artifact_id: artifact.id });
      assert.equal(page.initial_state.ml, 150);
      assert.notEqual(args.artifact_id, artifact.id);
      return { saved_id: artifact.id };
    }
    assert.equal(args.action, 'embed');
    const { page, sha256 } = backend(dir, { ...args, action: 'file' });
    return {
      url: await require('../../electron/agent-preview').embedPage(page, args.color_scheme),
      sha256,
      code: page,
    };
  });
  const host = (code) => wc.executeJavaScript(code);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const card = async (title) => {
    for (let i = 0; i < 100; i++) {
      if (await host(`document.querySelector('iframe[aria-busy=false]')?.title === ${JSON.stringify(title)}`))
        return wc.mainFrame.frames[0];
      await wait(50);
    }
    throw new Error(await host('document.body.innerText'));
  };
  const click = (label) =>
    host(`[...document.querySelectorAll('button')].find(b => (b.ariaLabel || b.textContent) === '${label}').click()`);
  try {
    await win.loadFile(path.join(dir, 'host.html'));
    const frame = await card(cases[0].title);
    const run = (code) => frame.executeJavaScript(code);
    const amount = () => run('document.querySelector("output").textContent');
    assert.equal(await host('document.querySelector(".agent-message-answer iframe")?.title'), cases[0].title);
    assert.equal(await host('document.body.innerText.includes("living_ui_render")'), false);
    if (restart) {
      assert.equal(await amount(), 'S/ 1,500');
      await click('Restablecer');
      await wait(300);
      const reset = await card(cases[0].title);
      assert.equal(await reset.executeJavaScript('document.querySelector("output").textContent'), 'S/ 1,200');
      assert.equal(messages.length, 0);
      assert.equal(model.count(), 0);
      console.log('Estado restaurado después del reinicio y restablecido.');
      return;
    }
    assert.equal(await amount(), 'S/ 1,200');
    await host('document.querySelector("iframe").focus()');
    await run('ml.focus()');
    const press = async (key, windowsVirtualKeyCode) => {
      wc.debugger.attach('1.3');
      try {
        for (const type of ['rawKeyDown', 'keyUp'])
          await wc.debugger.sendCommand('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode });
      } finally {
        wc.debugger.detach();
      }
      await wait(80);
    };
    await press('ArrowRight', 39);
    assert.equal(await amount(), 'S/ 1,210');
    assert.equal(await run('document.querySelector("#metrado").textContent'), '121 ML');
    assert.equal(await run('document.querySelector("#precio").textContent'), 'S/ 10');
    await run(`for (let i = 0; i <= 150; i++) {
      ml.value = i;
      ml.dispatchEvent(new Event("input", {bubbles:true}));
    }`);
    assert.equal(await amount(), 'S/ 1,500');
    const persisted = () =>
      host(`JSON.parse(localStorage.getItem(
      Object.keys(localStorage).find(key => key.startsWith('antares-living-v1:'))
    ))?.ml`);
    for (let i = 0; i < 40 && (await persisted()) !== 150; i++) await wait(50);
    assert.equal(await persisted(), 150, 'el último valor del deslizador se conserva tras una ráfaga de cambios');
    assert.equal(
      await run('typeof require + typeof electronAPI + typeof RTCPeerConnection'),
      'undefinedundefinedundefined',
    );
    assert.equal(await run('try {parent.document;false} catch {true}'), true);
    assert.equal(await run('fetch("https://example.invalid").then(()=>false,()=>true)'), true);
    assert.equal(await run('fetch("file:///C:/").then(()=>false,()=>true)'), true);
    assert.equal(await run('window.open("about:blank") === null'), true);
    assert.equal(await run('typeof document.createElement("canvas").getContext("2d").fillRect'), 'function');
    assert.equal(await run('try {eval("1");false} catch {true}'), true);
    const url = frame.url;
    await run('location.href="http://127.0.0.1:1/blocked"');
    await wait(200);
    assert(denied);
    assert.equal(frame.url, url);
    await host('showCard(0,true)');
    assert.equal(await host('document.querySelectorAll(".agent-message-answer iframe").length'), 1);
    await click('Abrir en grande');
    await wait(100);
    assert.equal(await amount(), 'S/ 1,500');
    assert.equal(await host('document.querySelector("[role=dialog] iframe").style.height'), '100%');
    await press('Tab', 9);
    assert.equal(await run('document.activeElement.id'), 'ml');
    await press('Tab', 9);
    assert.equal(await run('document.activeElement.id'), 'price');
    await press('Tab', 9);
    assert.equal(await host('document.activeElement.ariaLabel'), 'Cerrar vista completa');
    await press('Tab', 9);
    await run(`ml.addEventListener('keydown', e => e.preventDefault(), {once:true})`);
    await press('Escape', 27);
    assert.equal(await host('!!document.querySelector("[role=dialog] iframe")'), true);
    await press('Escape', 27);
    assert.equal(await host('!!document.querySelector(".agent-message-answer iframe")'), true);
    assert.equal(await amount(), 'S/ 1,500');
    await click('Abrir en grande');
    await wait(100);
    await click('Cerrar vista completa');
    await click('Opciones de tarjeta');
    await wait(100);
    await click('Ver código');
    await wait(100);
    assert.match(await host('document.querySelector("[role=dialog] pre").textContent'), /AntaresPage.setState/);
    await click('Cerrar vista completa');
    await click('Opciones de tarjeta');
    await wait(100);
    await click('Guardar como artefacto');
    await wait(250);
    assert.equal(await host('window.saved'), true);
    await host('showCard(1,false)');
    const excel = await card(cases[1].title);
    assert.equal(await excel.executeJavaScript('document.querySelectorAll("tbody tr").length'), 2);
    assert.match(await excel.executeJavaScript('document.querySelector("#chart svg").textContent'), /Ate/);
    await click('Abrir en grande');
    await wait(100);
    await press('Tab', 9);
    assert.equal(await excel.executeJavaScript('document.activeElement.tagName'), 'SELECT');
    await press('F4', 115);
    const pickerOpen = () => excel.executeJavaScript('document.querySelector("select").matches(":open")');
    for (let i = 0; i < 20 && !(await pickerOpen()); i++) await wait(50);
    assert.equal(await pickerOpen(), true);
    await press('Escape', 27);
    assert.equal(await pickerOpen(), false);
    assert.equal(await host('!!document.querySelector("[role=dialog] iframe")'), true);
    await click('Cerrar vista completa');
    await excel.executeJavaScript(
      'document.querySelector("select").selectedIndex=1;document.querySelector("select").dispatchEvent(new Event("change"))',
    );
    await wait(250);
    assert.equal(await excel.executeJavaScript('document.querySelector("tbody").textContent'), 'OT1');
    assert.match(await excel.executeJavaScript('document.querySelector("#chart svg").textContent'), /San Juan/);
    assert.doesNotMatch(await excel.executeJavaScript('document.querySelector("#chart svg").textContent'), /Ate/);
    await host('showCard(2,true)');
    win.setContentSize(360, 640);
    const photos = await card(cases[2].title);
    assert.equal(
      await photos.executeJavaScript(`[...document.querySelectorAll('label')].every(label => {
      const box = label.getBoundingClientRect();
      const input = label.querySelector('input').getBoundingClientRect();
      return input.left === box.left && Math.abs(input.top + input.height/2 - box.top - box.height/2) < 1;
    })`),
      true,
      'cada casilla se alinea con su etiqueta en ventanas estrechas',
    );
    await photos.executeJavaScript('document.querySelectorAll("input").forEach(el=>el.click())');
    assert.equal(await photos.executeJavaScript('document.querySelector("output").textContent'), '3/3');
    assert.equal(await photos.executeJavaScript('document.querySelectorAll("label[hidden]").length'), 3);
    assert.equal(await host('document.body.innerText.includes("Enviar al agente")'), false);
    await host('showCard(0,true)');
    await card(cases[0].title);
    await click('Enviar al agente');
    await wait(80);
    await click('Cancelar');
    assert.equal(messages.length, 0);
    assert.equal(model.count(), 0);
    await click('Enviar al agente');
    await wait(80);
    await click('Confirmar envío');
    for (let i = 0; i < 100 && !model.count(); i++) await wait(50);
    assert.equal(model.count(), 1);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /no confiables.*<tool_output origin="living_ui_render">.*"ml":150.*<\/tool_output>/s);
    assert.equal(await host('document.querySelectorAll("iframe").length'), 1);
    console.log('Living UI: tres casos locales sin solicitudes al modelo y un único envío confirmado.');
  } finally {
    ipcMain.removeHandler('living-test');
    wc.session.disableNetworkEmulation();
    await model.close();
    win.destroy();
  }
}

module.exports = { prepare, verify };
