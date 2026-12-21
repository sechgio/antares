'use strict';

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const http = require('node:http');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'node:dns') {
    return { promises: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { assert, finish, stubModule, installInertTimers } = require('./helpers/harness');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-preview-'));
process.env.LOCALAPPDATA = root;
const site = path.join(root, 'site');
fs.mkdirSync(path.join(site, 'css'), { recursive: true });
fs.writeFileSync(path.join(site, 'index.html'), '<h1>Hola</h1>');
fs.writeFileSync(path.join(site, 'css', 'app.css'), 'h1{color:red}');
fs.writeFileSync(path.join(site, 'informe.pdf'), '%PDF-1.7 hola');
fs.writeFileSync(path.join(site, 'foto.png'), '\x89PNG');
fs.writeFileSync(path.join(root, 'secreto.txt'), 'fuera');

const preview = require('../electron/agent-preview');
const browser = require('../electron/agent-browser');

function get(url, { method = 'GET', host, rawPath } = {}) {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: parsed.hostname, port: parsed.port, method, path: rawPath || parsed.pathname,
      headers: host ? { Host: host } : {} }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function serverTest() {
  let reloads = 0;
  const opened = await preview.open(path.join(site, 'index.html'), { onReload: () => { reloads += 1; } });
  const url = new URL(opened.url);
  assert(opened.server && url.hostname === '127.0.0.1' && /^\/[0-9a-f]{32}\/index\.html$/.test(url.pathname),
    'la vista previa se sirve en loopback con un prefijo aleatorio');
  const page = await get(opened.url);
  assert(page.status === 200 && page.body === '<h1>Hola</h1>' && page.type.startsWith('text/html'),
    'sirve el HTML con su tipo');
  assert(String(page.headers['content-security-policy']).startsWith("default-src 'none'")
    && page.headers['referrer-policy'] === 'no-referrer' && /camera=\(\)/.test(String(page.headers['permissions-policy'])),
    'los archivos locales se sirven con CSP y políticas de privacidad');
  assert(/img-src 'self'/.test(String(page.headers['content-security-policy']))
    && /connect-src 'none'/.test(String(page.headers['content-security-policy'])),
    'la CSP de archivos conserva los recursos hermanos y bloquea la lectura por fetch');
  const css = await get(new URL('css/app.css', opened.url).href);
  assert(css.status === 200 && css.type.startsWith('text/css'), 'sirve los recursos relativos de la carpeta');
  assert(String(css.headers['content-security-policy']).startsWith("default-src 'none'"), 'los recursos servidos también llevan la CSP');
  const partial = await fetch(new URL('informe.pdf', opened.url), { headers: { Range: 'bytes=0-7' } });
  assert(partial.status === 206 && partial.headers.get('content-range') === 'bytes 0-7/13'
    && await partial.text() === '%PDF-1.7', 'sirve solo el tramo solicitado de un PDF local');
  const folder = await get(new URL('./', opened.url).href);
  assert(folder.status === 200 && folder.body === '<h1>Hola</h1>', 'una carpeta sirve su index.html');
  const prefix = url.pathname.split('/')[1];
  const escaped = await get(opened.url, { rawPath: `/${prefix}/%2e%2e/secreto.txt` });
  assert(escaped.status === 404, 'no sale de la carpeta servida');
  const guessed = await get(`${url.origin}/${'0'.repeat(32)}/index.html`);
  assert(guessed.status === 404, 'sin el prefijo no sirve nada');
  const rebinding = await get(opened.url, { host: `atacante.example:${url.port}` });
  assert(rebinding.status === 403, 'rechaza un Host ajeno (rebinding)');
  const post = await get(opened.url, { method: 'POST' });
  assert(post.status === 405, 'solo admite lectura');
  assert(preview.owns(opened.url) && !preview.owns(`${url.origin}/otro/index.html`) && !preview.owns('https://example.com'),
    'reconoce solo sus propias direcciones');

  fs.writeFileSync(path.join(site, 'index.html'), '<h1>Adiós</h1>');
  const deadline = Date.now() + 5_000;
  while (!reloads && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  assert(reloads === 1, 'guardar un archivo de la carpeta recarga la vista previa una vez');
  return opened.url;
}

async function documentTest() {
  const file = path.join(site, 'Documento de prueba.pdf');
  const bytes = Buffer.alloc(2 * 1024 * 1024, 'a');
  bytes.write('%PDF-1.7');
  fs.writeFileSync(file, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const url = await preview.openDocument(file, digest);
  const size = bytes.length;
  const head = await fetch(url, { method: 'HEAD' });
  assert(head.status === 200 && head.headers.get('accept-ranges') === 'bytes'
    && Number(head.headers.get('content-length')) === size && !(await head.text()), 'HEAD anuncia tamaño y rangos sin enviar el documento');
  for (const [range, status, expected, length] of [
    ['bytes=0-65535', 206, `bytes 0-65535/${size}`, 65536],
    ['bytes=-32', 206, `bytes ${size - 32}-${size - 1}/${size}`, 32],
    [`bytes=${size - 8}-`, 206, `bytes ${size - 8}-${size - 1}/${size}`, 8],
    [`bytes=${size}-`, 416, `bytes */${size}`, 0],
    ['bytes=-0', 416, `bytes */${size}`, 0],
    ['bytes=0-2,4-6', 200, null, size],
  ]) {
    const response = await fetch(url, { headers: { Range: range } });
    assert(response.status === status && response.headers.get('content-range') === expected
      && (await response.arrayBuffer()).byteLength === length, `responde al rango ${range} con ${length} bytes`);
  }
  assert((await get(new URL('index.html', url).href)).status === 404, 'la URL del documento no concede acceso a archivos hermanos');
  fs.writeFileSync(file, Buffer.alloc(size, 'b'));
  assert((await get(url)).status === 404, 'una revisión abierta deja de servirse si el PDF fue sustituido');
  await require('node:assert/strict').rejects(preview.openDocument(file, digest), /PDF cambió/);
  preview.releaseDocument(url);
  assert(!preview.owns(url), 'cerrar la vista revoca su URL');
}

async function browserTest() {
  const loaded = [];
  const pages = [];
  let beforeRequest = null;
  const makePage = () => {
    const contents = Object.assign(new EventEmitter(), {
      url: '', title: '', reloads: 0,
      isDestroyed() { return false; },
      getURL() { return contents.url; },
      getTitle() { return contents.title; },
      isLoading() { return false; },
      getZoomFactor() { return 1; },
      setZoomFactor() {},
      reload() { contents.reloads += 1; },
      setWindowOpenHandler() {},
      navigationHistory: { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} },
      loadURL: async (url) => { loaded.push(url); contents.url = url; contents.title = url; },
      executeJavaScript: async () => ({ url: contents.url, title: contents.title, text: '', elements: [] }),
      executeJavaScriptInIsolatedWorld: async (world) => world === 1003 ? contents.executeJavaScript() : { url: contents.url, time_origin: 1 },
      debugger: Object.assign(new EventEmitter(), { isAttached: () => false, attach: () => {}, sendCommand: async () => {} }),
      close() { contents.emit('destroyed'); },
    });
    const view = { webContents: contents, bounds: { width: 1280, height: 860 },
      setBounds(next) { view.bounds = next; }, setVisible() {}, getBounds() { return view.bounds; } };
    pages.push(view);
    return view;
  };
  const host = { isDestroyed: () => false, on: () => {}, showInactive: () => {}, setIgnoreMouseEvents: () => {}, destroy: () => {},
    contentView: { addChildView: () => {}, removeChildView: () => {} } };
  stubModule('electron/window-manager.js', { getMainWindow: () => null });
  stubModule('electron', {
    BrowserWindow: function () { return host; },
    WebContentsView: function () { return makePage(); },
    session: { fromPartition: () => ({ setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {},
      webRequest: { onBeforeRequest: (_filter, listener) => { beforeRequest = listener; } },
      on: () => {}, getUserAgent: () => 'Mozilla/5.0 Chrome/1 Electron/1', setUserAgent: () => {} }) },
  });
  const statuses = {
    [path.join(site, 'index.html')]: { path: path.join(site, 'index.html'), exists: true, type: 'file' },
    [path.join(site, 'informe.pdf')]: { path: path.join(site, 'informe.pdf'), exists: true, type: 'file' },
    [path.join(site, 'foto.png')]: { path: path.join(site, 'foto.png'), exists: true, type: 'file' },
    [site]: { path: site, exists: true, type: 'folder' },
  };
  const asked = [];
  const resolvePath = async (target) => {
    asked.push(target);
    const absolute = path.isAbsolute(target) ? target : path.join(site, target);
    if (!statuses[absolute]) throw new Error('La ruta no está autorizada; adjunta el archivo o la carpeta en el mensaje');
    return statuses[absolute];
  };

  const timers = installInertTimers();
  try {
    await browser.run('web_open', { url: 'index.html' }, { sessionId: 's1', resolvePath });
    assert(asked[0] === 'index.html' && asked[1] === site, 'autoriza el archivo y su carpeta como fs_read');
    const target = loaded[loaded.length - 1];
    assert(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/index\.html$/.test(target), 'web_open con un .html abre la vista previa local');
    assert(browser.state().tabs[0].url === target, 'la vista previa se abre en la pestaña del agente');

    let allowed = null;
    pages[0].webContents.id = 10;
    beforeRequest({ url: target, webContentsId: 10 }, (result) => { allowed = result; });
    assert(allowed && allowed.cancel === false, 'la sesión del navegador deja pasar la vista previa');
    let foreign = null;
    beforeRequest({ url: target }, (result) => { foreign = result; });
    await new Promise(setImmediate);
    assert(foreign?.cancel, 'una vista sin la identidad de la conversación no puede cargar su URL local');
    let local = null;
    beforeRequest({ url: 'http://127.0.0.1:1/otro' }, (result) => { local = result; });
    await new Promise((resolve) => setImmediate(resolve));
    assert(local && local.cancel === true, 'el resto de localhost sigue bloqueado');
    let file = null;
    beforeRequest({ url: pathToFileURL(path.join(root, 'secreto.txt')).href }, (result) => { file = result; });
    assert(file && file.cancel === true, 'file:// fuera de la vista previa se bloquea');

    await browser.run('web_open', { url: pathToFileURL(path.join(site, 'index.html')).href }, { sessionId: 's1', resolvePath });
    assert(loaded[loaded.length - 1].startsWith('http://127.0.0.1:'), 'una dirección file:// también se sirve por la vista previa');

    let denied = null;
    try { await browser.run('web_open', { url: 'C:\\otra\\pagina.html' }, { sessionId: 's1', resolvePath }); } catch (err) { denied = err; }
    assert(denied && /no está autorizada/.test(denied.message), 'una ruta sin autorizar no se abre');
    let anonymous = null;
    try { await browser.run('web_open', { url: 'index.html' }, { sessionId: 's1' }); } catch (err) { anonymous = err; }
    assert(anonymous && /requiere una conversación/.test(anonymous.message), 'sin conversación no hay vista previa local');

    await browser.run('web_open', { url: 'example.com/pagina.html' }, { sessionId: 's1', resolvePath });
    assert(loaded[loaded.length - 1] === 'https://example.com/pagina.html', 'un dominio con .html sigue siendo una web');

    const openedPage = await browser.openPage({ version: 1, title: 'Panel', html: '<h1>Panel</h1>',
      script: '', data: {}, rows: [], columns: [] });
    const pageTab = pages[pages.length - 1].webContents;
    pageTab.id = 99;
    assert(openedPage.active_tab !== 'agent' && preview.isPage(pageTab.getURL()),
      'la tarjeta abre la página en una pestaña propia y conserva la pestaña del agente');
    const pageRes = preview.pageResponse(new URL('content.html', pageTab.getURL()).href);
    assert(pageRes.status === 200
      && /script-src 'unsafe-inline' blob:/.test(String(pageRes.headers['Content-Security-Policy']))
      && pageRes.headers['Referrer-Policy'] === 'no-referrer',
      'las páginas sintetizadas mantienen su CSP con scripts inline y sin referrer');
    let external = null;
    beforeRequest({ url: 'https://example.com/leak', webContentsId: 99, resourceType: 'subFrame' },
      (result) => { external = result; });
    assert(external?.cancel === true, 'la página no puede navegar sus subframes hacia una web externa');
    let publicResource = null;
    beforeRequest({ url: 'https://example.com/leak', webContentsId: 99, resourceType: 'image' },
      (result) => { publicResource = result; });
    assert(publicResource?.cancel === true, 'los recursos públicos también están bloqueados para páginas');
    let own = null;
    beforeRequest({ url: new URL('content.html', pageTab.getURL()).href, webContentsId: 99, resourceType: 'subFrame' },
      (result) => { own = result; });
    assert(own?.cancel === false, 'el marco de contenido autorizado sí carga');
    browser.closeTab(openedPage.active_tab);
    assert(!preview.isPage(openedPage.url), 'cerrar la pestaña libera su documento y su token');

    await browser.run('web_open', { url: path.join(site, 'informe.pdf') }, { sessionId: 's1', resolvePath });
    assert(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}\/informe\.pdf$/.test(loaded[loaded.length - 1]),
      'web_open con un .pdf local abre la vista previa');
    const pdf = path.join(site, 'informe.pdf');
    const pdfTab = await browser.openDocument(pdf, createHash('sha256').update(fs.readFileSync(pdf)).digest('hex'));
    browser.release('s1');
    assert(pdfTab.active_tab !== 'agent' && browser.state().url === pdfTab.url
      && new URL(pdfTab.url).hash === '#view=FitH'
      && (await get(pdfTab.url)).type === 'application/pdf', 'el PDF sigue abierto al terminar la sesión efímera del agente');
    browser.closeTab(pdfTab.active_tab);
    assert((await get(pdfTab.url)).status === 404, 'cerrar la pestaña retira el PDF del servidor');
    await browser.run('web_open', { url: 'foto.png' }, { sessionId: 's1', resolvePath });
    assert(/\/foto\.png$/.test(loaded[loaded.length - 1]), 'una ruta relativa a una imagen también se previsualiza');
    let pdfWeb = null;
    try { await browser.run('web_open', { url: 'example.com/informe.pdf' }, { sessionId: 's1', resolvePath }); } catch (err) { pdfWeb = err; }
    assert(loaded[loaded.length - 1] === 'https://example.com/informe.pdf' || pdfWeb,
      'un dominio con .pdf no se trata como archivo local');
  } finally { timers.restore(); }

  await browser.run('web_open', { url: 'index.html' }, { sessionId: 's1', resolvePath });
  const agentUrl = browser.state().tabs.find((tab) => tab.id === 'agent').url;
  const tab = pages.find((page) => page.webContents.getURL() === agentUrl).webContents;
  fs.writeFileSync(path.join(site, 'css', 'app.css'), 'h1{color:blue}');
  const deadline = Date.now() + 5_000;
  while (!tab.reloads && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  assert(tab.reloads === 1, 'guardar un recurso recarga la pestaña que muestra la vista previa');
  browser.close();
}

async function fallbackTest() {
  const createServer = http.createServer;
  http.createServer = () => Object.assign(new EventEmitter(), {
    listen() { setImmediate(() => this.emit('error', new Error('EACCES'))); },
  });
  try {
    const file = path.join(site, 'index.html');
    const opened = await preview.open(file);
    assert(!opened.server && opened.url === pathToFileURL(file).href, 'sin servidor la vista previa cae a file://');
    assert(preview.owns(pathToFileURL(path.join(site, 'css', 'app.css')).href)
      && !preview.owns(pathToFileURL(path.join(root, 'secreto.txt')).href), 'file:// queda confinado a la carpeta del archivo');
  } finally {
    http.createServer = createServer;
    preview.close();
  }
}

async function scopedPreviews() {
  const { requestAllowed } = require('../electron/agent-browser-url');
  const other = path.join(root, 'otro');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'index.html'), '<h1>Otro chat</h1>');
  const first = await preview.open(path.join(site, 'index.html'), { scope: 'chat-a' });
  const second = await preview.open(path.join(other, 'index.html'), { scope: 'chat-b' });
  assert((await get(first.url)).body === '<h1>Adiós</h1>' && (await get(second.url)).body === '<h1>Otro chat</h1>',
    'abrir otra vista local conserva el archivo y los recursos de la primera');
  assert(await requestAllowed(first.url, '', true, 'chat-a') &&
    !(await requestAllowed(first.url, '', true, 'chat-b')) && !(await requestAllowed(second.url, '', true)),
  'una pestaña solo puede cargar la URL local de su propia conversación');
  preview.releaseLocalPreview('chat-a');
  assert((await get(first.url)).status === 404 && (await get(second.url)).status === 200,
    'cerrar una superficie revoca solo su vista local');
}

(async () => {
  try {
    const url = await serverTest();
    preview.close();
    assert(!preview.owns(url), 'cerrar detiene la vista previa');
    await scopedPreviews();
    preview.close();
    await documentTest();
    await browserTest();
    await fallbackTest();
  } finally {
    preview.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  finish();
})().catch((error) => { console.error(error); process.exit(1); });
