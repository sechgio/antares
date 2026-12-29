'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const preview = require('../electron/agent-preview');
const pages = require('../electron/agent-pages');
const { stubModule } = require('./helpers/harness');

const page = { version: 1, title: 'Trabajos', html: '<h1>Trabajos</h1><input id="filter" oninput="bad()">'
  + '<script>window.unwanted = true</script>', script: 'document.querySelector("h1").textContent = AntaresPage.rows.length;',
  data: { text: '</script><img src=x onerror=bad()>' }, rows: [{ metrado: 80 }], columns: ['metrado'] };

async function verifyLivingUpdates() {
  const { content } = pages.documents({ ...page, living_ui: { demo: true, allow_send: false }, script: '' });
  const source = content.slice(content.lastIndexOf('<script>') + '<script>'.length, content.lastIndexOf('</script>'));
  const messages = [];
  const timers = [];
  const window = { AntaresPageCharts: {}, addEventListener() {} };
  let resize;
  let height = 200;
  await require('node:vm').runInNewContext(source, {
    window, TextEncoder, performance: { now: () => 0 },
    parent: { postMessage: data => messages.push(data) },
    document: { body: { getBoundingClientRect: () => ({ height }) } },
    ResizeObserver: class {
      constructor(callback) { resize = callback; }
      observe() {}
    },
    setTimeout: fn => timers.push(fn),
    fail: error => { throw error; },
  });
  const { AntaresPage: api } = window;
  for (let ml = 0; ml <= 150; ml++) {
    api.setState({ ml });
    height = 200 + ml;
    resize();
  }
  assert.equal(api.state.ml, 150, 'el cálculo local recibe cada cambio sin esperar al anfitrión');
  assert.equal(timers.length, 2, 'altura y estado mantienen una sola actualización pendiente cada uno');
  for (const flush of timers.splice(0)) flush();
  assert.deepEqual(messages.filter(m => m.type === 'antares-page-height').map(m => m.height), [200, 350]);
  assert.deepEqual(messages.filter(m => m.type === 'living-state').map(m => JSON.parse(m.json).ml), [0, 150]);
  api.setState({ ml: 151 });
  api.setState({ label: 'á'.repeat(8192) });
  timers.shift()();
  assert.equal(messages.at(-1).type, 'living-invalid');
  api.setState({ ml: 120 });
  timers.shift()();
  assert.equal(messages.at(-1).json, '{"ml":120}');
}

(async () => {
  const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'antares-pages-')));
  try {
    await verifyLivingUpdates();
    const thumbnail = pages.preview(page, 'dark');
    assert.match(thumbnail, /script-src 'none'/);
    assert.match(thumbnail, /color-scheme:dark/);
    assert.match(thumbnail, /<h1>Trabajos<\/h1>/);
    assert.doesNotMatch(thumbnail, /<script|oninput=|AntaresPage|window\.unwanted/);
    assert.doesNotMatch(pages.documents(page, 'dark" onload="bad()').content, /onload=/);
    assert.equal(pages.scriptSyntaxError(page.script), null);
    assert.equal(pages.scriptSyntaxError('const total = await Promise.resolve(1);'), null);
    assert.match(pages.scriptSyntaxError('const a = 1;\nconst b = "sin cerrar;'), /línea 2/);
    const [first, parallel] = await Promise.all([preview.openPage(page, 'dark'), preview.openPage(page, 'light')]);
    assert.equal(new URL(first).protocol, 'antares-page:');
    assert.equal(new URL(first).origin, new URL(parallel).origin);
    assert.equal(new URL(first).hostname, 'frame');
    const parallelContent = preview.pageResponse(new URL('content.html', parallel).href);
    assert.equal(parallelContent.status, 200);
    assert.match(parallelContent.body, /color-scheme:light/);
    preview.releasePage(parallel);
    const shell = preview.pageResponse(first);
    assert.equal(shell.status, 200);
    assert.match(shell.body, /sandbox="allow-scripts"/);
    assert.match(shell.body, /<title>Trabajos<\/title>/);
    assert.match(shell.headers['Content-Security-Policy'], /frame-src 'self'/);
    const frame = preview.pageResponse(new URL('content.html', first).href);
    const csp = frame.headers['Content-Security-Policy'];
    assert.match(csp, /connect-src 'none'/);
    assert.match(csp, /sandbox allow-scripts/);
    assert.doesNotMatch(csp, /allow-same-origin|unsafe-eval/);
    const embed = await preview.embedPage(page, 'dark');
    assert.ok(preview.isPage(embed) && embed.endsWith('/content.html'));
    const embedded = preview.pageResponse(embed);
    const living = preview.pageResponse(await preview.embedPage({ ...page, living_ui: { demo: false, allow_send: false } }, 'light'));
    const policy = living.headers['Content-Security-Policy'];
    assert.match(policy, /script-src 'sha256-/);
    assert.doesNotMatch(policy, /script-src [^;]*(unsafe|blob:|https?:|data:)/);
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /connect-src 'none'/);
    assert.doesNotMatch(living.body, /window\.unwanted|oninput=|<img src=x/);
    assert.match(living.body, /var pele=/);
    const read = fs.readFileSync;
    const modulePath = require.resolve('../electron/agent-pages');
    const cached = require.cache[modulePath];
    try {
      delete require.cache[modulePath];
      fs.readFileSync = (filename, ...args) => {
        if (String(filename).endsWith('pele.global.js')) throw new Error('Pele ausente');
        return read(filename, ...args);
      };
      await assert.rejects(preview.embedPage({ ...page, living_ui: { demo: true, allow_send: false } }), /Pele/);
    } finally {
      fs.readFileSync = read;
      require.cache[modulePath] = cached;
    }
    assert.match(embedded.headers['Content-Security-Policy'], /connect-src 'none'/);
    const embeddedHtml = embedded.body;
    assert.match(embeddedHtml, /antares-page-height[\s\S]*<\/script><\/body><\/html>$/);
    assert.match(embeddedHtml, /event\.source !== parent[\s\S]*antares-page-theme/);
    assert.match(embeddedHtml, /event\.data\.colorScheme[\s\S]*style\.colorScheme/);
    assert.match(embeddedHtml, /display: flow-root/);
    const html = frame.body;
    assert.match(html, /color-scheme:dark/);
    assert.doesNotMatch(html, /window\.unwanted|oninput=/);
    assert.doesNotMatch(html, /script-src 'none'/);
    assert.match(html, /window\.AntaresPage/);
    assert.match(html, /import\(source\)/);
    assert.doesNotMatch(html, /<img src=x/);
    assert.equal(frame.headers['Referrer-Policy'], 'no-referrer');
    assert.match(html, /var pele=/, 'la página incluye el motor Pele');
    assert.match(html, /AntaresPageCharts/, 'la página expone la API de gráficos');
    assert.match(html, /chartToMermaid/, 'la página incluye el contrato chart compartido');
    assert.match(html, /--pele-series-1/, 'la página tema las series de Pele');
    assert.match(html, /ResizeObserver/, 'los gráficos escuchan el ancho del contenedor');
    assert.match(html, /xyChart: \{ width \}/, 'los gráficos se renderizan al ancho del contenedor');
    assert.match(html, /\.page-chart svg \{ display: block; max-width: 100%/, 'el SVG no se escala más allá de su tamaño intrínseco');
    assert.doesNotMatch(pages.preview(page, 'dark'), /var pele=|AntaresPageCharts/, 'la miniatura no carga el motor');
    assert.doesNotMatch(pages.documents(page, 'dark', { charts: false }).content, /var pele=/, 'charts:false omite el motor');
    assert.match(embeddedHtml, /var pele=/, 'la página embebida también incluye el motor');
    const second = await preview.openPage({ ...page, title: 'Otra' });
    assert.notEqual(first, second);
    fs.writeFileSync(path.join(root, 'index.html'), '<p>Preview</p>');
    const filePreview = await preview.open(path.join(root, 'index.html'));
    assert.equal(preview.pageResponse(first).status, 200);
    assert.equal(preview.pageResponse(second).status, 200);
    assert.equal(preview.pageResponse(new URL('secret.txt', first).href).status, 404);
    assert.equal(preview.pageResponse(first.replace(/\/[0-9a-f]{32}\//, '/0123456789abcdef0123456789abcdef/')).status, 404);
    assert.equal(preview.pageResponse(first.replace('//frame/', '//evil/')).status, 404);
    assert.equal(preview.pageResponse('antares-page://frame/short/index.html').status, 404);
    assert.equal(preview.pageResponse(first, 'POST').status, 405);
    assert.equal(preview.pageResponse(first, 'HEAD').status, 200);
    assert.equal(preview.pageResponse(first, 'HEAD').body, '');
    assert.equal(filePreview.server, true);
    const htmlPath = path.join(root, 'index.html');
    const live = await preview.open(htmlPath, { scope: 's1' });
    const htmlFile = await preview.htmlPreview(htmlPath, 's1');
    assert.equal(htmlFile.matches(live.url), true);
    assert.equal(htmlFile.matches(filePreview.url), false);
    assert.equal((await preview.htmlPreview(htmlPath, 's2')).matches(live.url), false);
    const isolated = await htmlFile.createUrl();
    assert.equal(htmlFile.matches(isolated), true);
    assert.equal(preview.pageResponse(new URL('secret.txt', isolated).href).status, 404);
    preview.releasePage(isolated);
    assert.equal(htmlFile.matches(isolated), false);
    fs.writeFileSync(htmlPath, 'Modificado');
    await assert.rejects(htmlFile.createUrl(), /cambió/);
    fs.truncateSync(htmlPath, 5 * 1024 * 1024 + 1);
    await assert.rejects(preview.htmlPreview(htmlPath, 's1'), /5 MiB/);
    const leaked = await fetch(`${new URL(filePreview.url).origin}${new URL(first).pathname}`);
    assert.equal(leaked.status, 404);
    await assert.rejects(preview.openPage({ ...page, version: 99 }), /no es válida/);
    preview.releasePage(second);
    assert.equal(preview.pageResponse(second).status, 404);
    assert.equal(preview.pageResponse(new URL('content.html', second).href).status, 404);
    assert.equal(preview.pageResponse(first).status, 200);

    let opened = 0;
    let shellOpens = 0;
    stubModule('electron/agent-runtime', { open: async () => {} });
    stubModule('electron/agent-shared', { requireSession: async (id) => assert.equal(id, 's1') });
    stubModule('electron/ipc-router', { _callBackend: async (method, params) => {
      assert.equal(method, 'agent_internal_artifact_action');
      if (params.action === 'save_living_ui') {
        assert.equal(params.panel_id, 'p');
        assert.equal(params.state_json, '{"ml":150}');
        return { artifact: { id: 'snapshot' } };
      }
      if (params.action === 'save_design_adjustments') {
        assert.deepEqual(params.adjustments, { board: { accent: '#123456' } });
        assert.equal(params.sha256, 'h1');
        return { sha256: 'h2' };
      }
      assert.equal(params.action, 'file');
      assert.equal(params.artifact_id, 'p1');
      return { page };
    } });
    let openedPdf = 0;
    stubModule('electron/agent-browser', {
      openPage: async (value, scheme) => {
        assert.equal(value, page); assert.equal(scheme, 'dark'); opened += 1;
      },
      openDocument: async (filename, hash) => {
        assert.equal(filename, 'Informe.pdf'); assert.equal(hash, 'revision'); openedPdf += 1;
      },
    });
    stubModule('electron', { shell: { openPath: () => { shellOpens += 1; } } });
    const { handleAgentCall } = require('../electron/agent-handlers');
    assert.deepEqual(await handleAgentCall('agent_artifact_action', {
      session_id: 's1', artifact_id: 'p1', action: 'save_living_ui', panel_id: 'p', sha256: 'h1', state_json: '{"ml":150}',
    }), { saved_id: 'snapshot' });
    const miniature = await handleAgentCall('agent_artifact_action', {
      session_id: 's1', artifact_id: 'p1', action: 'preview', color_scheme: 'light',
    });
    assert.match(miniature.html, /color-scheme:light/);
    assert.doesNotMatch(miniature.html, /<script|AntaresPage/);
    assert.equal(opened, 0);
    const result = await handleAgentCall('agent_artifact_action', {
      session_id: 's1', artifact_id: 'p1', action: 'open', color_scheme: 'dark',
    });
    assert.deepEqual(result, { opened: true });
    assert.equal(opened, 1);
    assert.equal(shellOpens, 0);
    const saved = await handleAgentCall('agent_artifact_action', {
      session_id: 's1', artifact_id: 'p1', action: 'save_design_adjustments', sha256: 'h1',
      adjustments: { board: { accent: '#123456' } },
    });
    assert.deepEqual(saved, { sha256: 'h2' });
    await assert.rejects(handleAgentCall('agent_artifact_action', { session_id: 's1', artifact_id: 'p1', action: 'save' }), /dentro de Agent/);
    assert.equal(opened, 1);
    const pdfActions = [];
    stubModule('electron/ipc-router', { _callBackend: async (_method, params) => {
      pdfActions.push(params.action);
      return params.action === 'file' ? { path: 'Informe.pdf', sha256: 'revision' } : { png_base64: 'png' };
    } });
    const pdf = await handleAgentCall('agent_artifact_action', { session_id: 's1', artifact_id: 'pdf', action: 'preview' });
    assert.equal(pdf.png_base64, 'png');
    assert.deepEqual(pdfActions, ['file', 'preview']);
    const request = { session_id: 's1', artifact_id: 'pdf', action: 'open_in_browser' };
    await assert.rejects(handleAgentCall('agent_artifact_action', { ...request, sha256: 'anterior' }), /PDF cambió/);
    assert.equal(openedPdf, 0);
    const openedDocument = await handleAgentCall('agent_artifact_action', { ...request, sha256: 'revision' });
    assert.deepEqual(openedDocument, { opened: true });
    assert.equal(openedPdf, 1);
    assert.equal(shellOpens, 0);
    console.log('Páginas: esquema privilegiado, aislamiento, reapertura y acción IPC aprobados.');
  } finally {
    preview.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
