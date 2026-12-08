'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { assert, finish, makeTempDir, stubModule } = require('./helpers/harness');

const calls = [];
const loaded = [];
let filter = null;
let protocolHandler = null;
let windows = 0;
let measured = { content_height: 300, layers: [{ id: 'title', tag: 'h1', box: { x: 56, y: 40, w: 400, h: 64 } }] };

class FakeImage {
  constructor(width, height) {
    this.size = { width, height };
  }
  getSize() {
    return this.size;
  }
  resize({ width, height }) {
    return new FakeImage(width, height);
  }
  toJPEG() {
    return Buffer.from('jpeg');
  }
}

class FakeWindow {
  constructor(options) {
    windows += 1;
    this.options = options;
    this.destroyed = false;
    this.webContents = {
      setWindowOpenHandler() {},
      on() {},
      loadURL: async (url) => {
        loaded.push(url);
      },
      debugger: {
        attach() {},
        sendCommand: async (method, params) => {
          calls.push([method, params]);
          if (method === 'Page.captureScreenshot')
            return { data: Buffer.from(JSON.stringify(params.clip)).toString('base64') };
          if (method === 'Runtime.evaluate' && params.returnByValue) return { result: { value: measured } };
          return { result: { value: true } };
        },
      },
    };
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
  }
}

stubModule('electron', {
  BrowserWindow: FakeWindow,
  nativeImage: {
    createFromBuffer: (buffer) => {
      const clip = JSON.parse(buffer.toString());
      const scale = calls.find(([method]) => method === 'Emulation.setDeviceMetricsOverride')[1].deviceScaleFactor;
      return new FakeImage(clip.width * scale, clip.height * scale);
    },
  },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler() {},
      protocol: {
        handle: (_scheme, handler) => {
          protocolHandler = handler;
        },
      },
      webRequest: {
        onBeforeRequest: (handler) => {
          filter = handler;
        },
      },
    }),
  },
});

const backend = [];
const board = { name: 'Home.html', revision: 4, w: 1440, h: 4000, html: '<!doctype html><p>x</p>', review: 'revisa' };
stubModule('electron/ipc-router.js', {
  _callBackend: async (method, params) => {
    backend.push([method, params]);
    if (params.name === 'Nope.html') throw new Error('No existe el artboard Nope.html');
    return board;
  },
});

const tools = require('../electron/agent-design-tools');
const { nativeToolSpecs, runNativeTool } = require('../electron/agent-native-tools');

(async () => {
  const specs = nativeToolSpecs().filter((spec) => spec.module === 'design');
  assert(
    JSON.stringify(specs.map((spec) => spec.name)) ===
      JSON.stringify(['design_board_screenshot', 'design_board_measure']),
    'las herramientas de captura y medida de Design se registran como nativas',
  );
  assert(
    specs.every((spec) => spec.gated === false && spec.inputSchema.required.includes('name')),
    'son de solo lectura y piden el artboard',
  );

  const dir = makeTempDir('design-shots');
  const shot = await tools.run('design_board_screenshot', { name: 'Home.html' }, { sessionId: 's1', dir });
  assert(
    backend[0][0] === 'agent_internal_design_board' && backend[0][1].review === true,
    'una captura deja pendiente el veredicto',
  );
  const metrics = calls.find(([method]) => method === 'Emulation.setDeviceMetricsOverride')[1];
  assert(
    metrics.width === 1440 && metrics.height === 4000 && metrics.deviceScaleFactor === 1,
    'el viewport es el artboard',
  );
  assert(shot.height === 1800 && shot.width === 648, 'la imagen se reduce a 1800 px en su lado mayor');
  assert(
    shot.image.mime === 'image/jpeg' && path.dirname(shot.image.path) === dir && fs.existsSync(shot.image.path),
    'la captura se guarda como JPEG en la carpeta de capturas de la conversación',
  );
  assert(shot.review === 'revisa', 'la captura recuerda la revisión');

  const docUrl = loaded.find((url) => url.startsWith('antares-design-capture:'));
  assert(docUrl, 'el documento se sirve desde memoria, sin archivos temporales');
  const allowed = (url) => new Promise((resolve) => filter({ url }, (verdict) => resolve(!verdict.cancel)));
  assert(!(await allowed(docUrl)), 'el documento deja de servirse al terminar la captura');
  assert(await allowed('https://fonts.gstatic.com/s/x.woff2'), 'las fuentes de Google cargan como en el editor');
  for (const blocked of ['https://example.com/x.png', 'http://fonts.gstatic.com/x', 'file:///C:/Windows/win.ini']) {
    assert(!(await allowed(blocked)), `la ventana de captura bloquea ${blocked}`);
  }
  assert((await protocolHandler({ url: docUrl })).status === 404, 'un documento ya servido no se vuelve a entregar');

  calls.length = 0;
  const crop = await tools.run(
    'design_board_screenshot',
    { name: 'Home.html', id: 'title', scale: 2 },
    { sessionId: 's1', dir },
  );
  const capture = calls.find(([method]) => method === 'Page.captureScreenshot')[1];
  assert(
    JSON.stringify(capture.clip) === JSON.stringify({ x: 56, y: 40, width: 400, height: 64, scale: 1 }),
    'id recorta a la caja de la capa',
  );
  assert(crop.width === 800 && crop.scale === 2, 'scale 2 duplica la resolución');
  assert(windows === 1, 'las capturas reutilizan la ventana aislada');

  measured = { content_height: 300, layers: [{ id: 'nope', missing: true }] };
  let missing = '';
  await tools
    .run('design_board_screenshot', { name: 'Home.html', id: 'nope' }, { sessionId: 's1', dir })
    .catch((err) => {
      missing = err.message;
    });
  assert(missing.includes('No existe la capa nope'), 'una capa inexistente se explica');

  const measure = await tools.run(
    'design_board_measure',
    { name: 'Home.html', ids: ['nope'] },
    { sessionId: 's1', dir },
  );
  assert(
    backend.at(-1)[1].review === false && measure.content_height === 300 && measure.w === 1440,
    'medir no pide veredicto y devuelve el alto del contenido',
  );
  assert(tools.measureScript(['a"b'], true).includes(JSON.stringify(['a"b'])), 'los ids se incrustan escapados');
  new Function(tools.measureScript(['x'], true));

  let failed = '';
  await tools.run('design_board_screenshot', { name: 'Nope.html' }, { sessionId: 's1', dir }).catch((err) => {
    failed = err.message;
  });
  const after = await tools.run('design_board_measure', { name: 'Home.html' }, { sessionId: 's1', dir });
  assert(failed.includes('Nope.html') && after.name === 'Home.html', 'un fallo no bloquea la cola de capturas');
  const userData = makeTempDir('design-user');
  stubModule('electron/canvas-assets.js', { antaresUserData: (...parts) => path.join(userData, ...parts) });
  const routed = await runNativeTool('design_board_screenshot', { name: 'Home.html' }, { sessionId: 's/1' });
  assert(
    path.dirname(routed.image.path) === path.join(userData, 'ai-agent', 'drafts', 's1.screens'),
    'runNativeTool guarda la captura junto a los borradores de la conversación, donde el agente puede adjuntarla',
  );
  assert(tools.fitWarning({ content_height: 800, h: 820 }) === '', 'un hueco pequeño no avisa');
  assert(
    tools.fitWarning({ content_height: 3100, h: 2820 }).includes('se recortan 280 px'),
    'avisa del contenido recortado',
  );
  assert(tools.fitWarning({ content_height: 2400, h: 2820 }).includes('sobran 420 px'), 'avisa del hueco vacío');
  measured = { content_height: 3000, layers: [] };
  const fitted = await tools.fit('s1', 'Home.html');
  assert(
    fitted.content_height === 3000 && fitted.h === 4000 && fitted.warning?.includes('sobran 1000 px'),
    'fit mide el artboard escrito',
  );
  finish();
})();
