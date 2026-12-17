const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createFileCapability } = require('../electron/file-capabilities');
const { installInertTimers } = require('./helpers/harness');

const { renderHtmlToPdf, _resetPdfRenderPool } = require('../electron/pdf-render');

class EventEmitterBrowserWindow {
  static instances = [];

  constructor(options) {
    this.options = options;
    this.destroyed = false;
    this.interceptors = [];
    this.webContents = Object.assign(new EventEmitter(), {
      session: { webRequest: { onBeforeRequest: (filter, handler) => { this.interceptors.push({ filter, handler }); } } },
      executeJavaScript: async () => true,
      printToPDF: async () => Buffer.from('%PDF-test'),
    });
    EventEmitterBrowserWindow.instances.push(this);
  }

  async loadFile() {
    this.webContents.emit('did-finish-load');
  }

  async loadURL() {
    this.webContents.emit('did-finish-load');
  }

  isDestroyed() {
    return this.destroyed;
  }

  destroy() {
    this.destroyed = true;
  }
}

class FailingBrowserWindow extends EventEmitterBrowserWindow {
  async loadFile() {
    this.webContents.emit('did-fail-load', {}, -2, 'fixture load failed');
  }
}

async function checkLocalImages() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdf-images-'));
  const read = fs.readFile;
  const sources = ['1', '10', 'unused'];
  const reads = [];
  let active = 0;
  let peak = 0;
  let rendered;
  class ImageWindow extends EventEmitterBrowserWindow {
    async loadFile(file) {
      rendered = await read(file, 'utf8');
      await super.loadFile();
    }
  }
  try {
    const localImagePaths = {};
    for (const name of sources) {
      const filePath = path.join(dir, name + '.jpg');
      await fs.writeFile(filePath, name);
      localImagePaths['antares-local-image:' + name] = createFileCapability({ filePath, mode: 'read', webContentsId: null }).token;
    }
    fs.readFile = async (file, ...args) => {
      reads.push(path.basename(file));
      peak = Math.max(peak, ++active);
      try { return await read(file, ...args); } finally { active--; }
    };
    const html = '<p>Inicio</p><img src="antares-local-image:10"><img src="antares-local-image:1"><p>Fin</p>';
    const pdf = await renderHtmlToPdf({ html, localImagePaths }, { BrowserWindow: ImageWindow });
    await fs.rm(pdf.saved_path);
    assert.equal(peak, 1, 'solo carga una imagen por vez');
    assert.deepEqual(reads, ['10.jpg', '1.jpg'], 'solo lee los archivos usados en el HTML');
    assert.ok(rendered.includes('<p>Inicio</p><img src="data:image/jpeg;base64,MTA="><img src="data:image/jpeg;base64,MQ=="><p>Fin</p>'));
  } finally {
    fs.readFile = read;
    _resetPdfRenderPool();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function run() {
  await checkLocalImages();
  const timers = installInertTimers({ isInert: (ms) => ms === 15_000, fastForward: false });
  _resetPdfRenderPool();
  EventEmitterBrowserWindow.instances.length = 0;
  try {
    const first = await renderHtmlToPdf(
      { html: '<html><body>first</body></html>', filename: 'listener-first.pdf' },
      { BrowserWindow: EventEmitterBrowserWindow },
    );
    const window = EventEmitterBrowserWindow.instances[0];
    assert.equal(window.webContents.listenerCount('did-fail-load'), 0);
    assert.equal(window.webContents.listenerCount('did-finish-load'), 0);

    const registered = window.interceptors.find((item) => typeof item.handler === 'function');
    assert.ok(registered, 'el render registra el filtro de webRequest');
    assert.deepEqual(registered.filter.urls, ['<all_urls>'], 'el filtro cubre todos los esquemas, file: incluido');
    const allowData = await new Promise((resolve) => registered.handler({ url: 'data:image/png;base64,AAAA' }, resolve));
    assert.deepEqual(allowData, { cancel: false }, 'las imágenes incrustadas data: pasan el filtro');
    const allowFonts = await new Promise((resolve) => registered.handler({ url: 'https://fonts.googleapis.com/css2?family=Inter' }, resolve));
    assert.deepEqual(allowFonts, { cancel: false }, 'las fuentes de Google siguen pasando el filtro');
    const blockFile = await new Promise((resolve) => registered.handler({ url: 'file:///C:/Users/secreto.png' }, resolve));
    assert.deepEqual(blockFile, { cancel: true }, 'un file: no autorizado se cancela aunque evada el sanitizador');
    const blockRemote = await new Promise((resolve) => registered.handler({ url: 'https://example.com/exfil' }, resolve));
    assert.deepEqual(blockRemote, { cancel: true }, 'una petición remota que no sea fuente se cancela');
    await fs.rm(first.saved_path, { force: true });

    const second = await renderHtmlToPdf(
      { html: '<html><body>second</body></html>', filename: 'listener-second.pdf' },
      { BrowserWindow: EventEmitterBrowserWindow },
    );
    await fs.rm(second.saved_path, { force: true });

    assert.equal(EventEmitterBrowserWindow.instances.length, 2);
    for (const pooledWindow of EventEmitterBrowserWindow.instances) {
      assert.equal(pooledWindow.webContents.listenerCount('did-fail-load'), 0);
      assert.equal(pooledWindow.webContents.listenerCount('did-finish-load'), 0);
    }

    const [firstIdle] = timers.inertTimers;
    assert.equal(timers.inertTimers.size, 2, 'cada ventana en reposo programa su cierre');
    const third = await renderHtmlToPdf(
      { html: '<html><body>third</body></html>', filename: 'listener-third.pdf' },
      { BrowserWindow: EventEmitterBrowserWindow },
    );
    assert.equal(EventEmitterBrowserWindow.instances.length, 2);
    assert.equal(timers.inertTimers.has(firstIdle), false, 'reutilizar la ventana cancela el cierre anterior');
    firstIdle.fn();
    assert.equal(window.isDestroyed(), false, 'un cierre obsoleto no destruye una ventana reutilizada');
    for (const timer of timers.inertTimers) timer.fn();
    for (const pooledWindow of EventEmitterBrowserWindow.instances) {
      assert.equal(pooledWindow.webContents.listenerCount('did-fail-load'), 0);
      assert.equal(pooledWindow.webContents.listenerCount('did-finish-load'), 0);
      assert.equal(pooledWindow.isDestroyed(), true, 'el proceso de impresión se libera al quedar inactivo');
    }
    await fs.rm(third.saved_path, { force: true });

    _resetPdfRenderPool();
    FailingBrowserWindow.instances.length = 0;
    await assert.rejects(
      renderHtmlToPdf(
        { html: '<html><body>failure</body></html>', filename: 'listener-fail.pdf' },
        { BrowserWindow: FailingBrowserWindow },
      ),
      /fixture load failed/,
    );
    const failed = FailingBrowserWindow.instances;
    assert.equal(failed.length, 1);
    assert.equal(failed[0].webContents.listenerCount('did-fail-load'), 0);
    assert.equal(failed[0].webContents.listenerCount('did-finish-load'), 0);
  } finally {
    _resetPdfRenderPool();
    timers.restore();
  }
}

run().then(() => {
  console.log('PDF render listener tests passed.');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
