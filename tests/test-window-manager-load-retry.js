const { EventEmitter } = require('events');
const { assert, finish, stubModule, evictModule, installInertTimers } = require('./helpers/harness');

function makeHarness(isPackaged = true) {
  const state = { loadFileCalls: 0, loadURLCalls: [], logEvents: [], calls: [], windowOpts: null, currentURL: 'file:///app/dist/index.html' };

  const webContents = new EventEmitter();
  webContents.session = Object.assign(new EventEmitter(), {
    webRequest: { onHeadersReceived: () => {}, onBeforeSendHeaders: () => {} },
    setPermissionRequestHandler: (handler) => { state.permissionRequest = handler; },
    setPermissionCheckHandler: (handler) => { state.permissionCheck = handler; },
  });
  webContents.setBackgroundThrottling = () => {};
  webContents.setWindowOpenHandler = () => {};
  webContents.isLoadingMainFrame = () => false;
  webContents.openDevTools = () => state.calls.push('openDevTools');
  webContents.toggleDevTools = () => state.calls.push('toggleDevTools');
  webContents.getURL = () => state.currentURL;

  const win = new EventEmitter();
  win.webContents = webContents;
  win.isDestroyed = () => false;
  win.show = () => { state.calls.push('show'); };
  win.maximize = () => { state.calls.push('maximize'); };
  win.isVisible = () => true;
  win.loadFile = () => {
    state.loadFileCalls += 1;
    return state.loadFileRejects ? Promise.reject(new Error('load_file fallo')) : Promise.resolve();
  };
  win.loadURL = (url) => {
    state.loadURLCalls.push(url);
    state.currentURL = url;
    return Promise.resolve();
  };

  state.win = win;
  stubModule('electron', {
    BrowserWindow: function FakeBrowserWindow(opts) { state.windowOpts = opts; return win; },
    screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1280, height: 800 } }) },
    app: { isPackaged },
    shell: { openExternal: () => Promise.resolve() },
  });
  stubModule('electron/app-log.js', {
    appendLogEvent: (...args) => state.logEvents.push(args),
  });

  evictModule('electron/window-manager.js');
  return state;
}

function fireReload(webContents, { key = 'r', control = true, meta = false, type = 'keyDown' } = {}) {
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  webContents.emit('before-input-event', event, { type, key, control, meta });
  return event;
}

async function main() {
  const timers = installInertTimers({ isInert: (delay) => delay === 20_000 });
  try {
    const state = makeHarness();
    const { createWindow } = require('../electron/window-manager.js');
    createWindow(false);

    assert(state.loadFileCalls === 1, 'createWindow carga el renderer empaquetado con loadFile');
    assert(state.windowOpts && state.windowOpts.show === false, 'la ventana nace oculta hasta que el contenido está listo');
    const renderer = state.win.webContents;
    renderer.mainFrame = { frames: [{ url: 'antares-page://frame/living-0123456789abcdef0123456789abcdef/content.html' }] };
    const download = { prevented: false, preventDefault() { this.prevented = true; } };
    renderer.session.emit('will-download', download, { getURL: () => 'blob:null/test' }, renderer);
    assert(download.prevented, 'la sesión bloquea descargas desde la página interactiva');

    state.loadFileRejects = true;
    state.win.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///x', true);
    await new Promise((resolve) => timers.original.setTimeout(resolve, 25));

    assert(state.loadURLCalls.length === 1, 'el segundo fallo muestra la página de recuperación');
    assert(state.calls.includes('show'), 'la ventana se hace visible cuando la carga inicial falla');
    const page = decodeURIComponent(state.loadURLCalls[0].replace('data:text/html;charset=utf-8,', ''));
    assert(page.includes('Ctrl+R'), 'la página de fallo anuncia la tecla de reintento');
    assert(!page.includes('Ver → Recargar'), 'la página ya no promete un menú inalcanzable');

    const beforeManual = state.loadFileCalls;
    let event = fireReload(state.win.webContents);
    assert(event.prevented === true, 'Ctrl+R en la página de fallo consume el evento');
    assert(state.loadFileCalls === beforeManual + 1, 'Ctrl+R en la página de fallo vuelve a cargar el renderer');

    state.loadFileRejects = false;
    state.currentURL = 'file:///app/dist/index.html';
    const before = state.loadFileCalls;
    event = fireReload(state.win.webContents);
    assert(event.prevented === false, 'Ctrl+R fuera de la página de fallo no se intercepta');
    assert(state.loadFileCalls === before, 'Ctrl+R con el renderer cargado no recarga');

    state.currentURL = 'data:text/html;charset=utf-8,x';
    const unmodified = fireReload(state.win.webContents, { control: false });
    assert(unmodified.prevented === false, 'la tecla R sin Control no dispara el reintento');
    const otherKey = fireReload(state.win.webContents, { key: 'w' });
    assert(otherKey.prevented === false, 'Control+W no dispara el reintento');
    const keyUp = fireReload(state.win.webContents, { type: 'keyUp' });
    assert(keyUp.prevented === false, 'keyUp no dispara el reintento');

    state.win.emit('ready-to-show');
    assert(
      state.calls.slice(-2).join(',') === 'maximize,show',
      'ready-to-show maximiza y muestra la ventana en ese orden',
    );
    const readyEvent = state.logEvents.find(([, event, fields]) =>
      event === 'renderer.lifecycle' && fields.reason === 'ready_to_show',
    );
    assert(readyEvent !== undefined, 'ready-to-show records the desktop startup duration');
    assert(Number.isFinite(readyEvent[2].duration_ms), 'ready-to-show duration is finite');

    assert(!fireReload(state.win.webContents, { key: 'F12', control: false }).prevented,
      'la build instalada no intercepta F12');
    renderer.emit('destroyed');
    assert(renderer.session.listenerCount('will-download') === 0, 'destruir la ventana retira el listener de descarga');
    const dev = makeHarness(false);
    require('../electron/window-manager.js').createWindow(true);
    const contents = dev.win.webContents;
    assert(!dev.calls.includes('openDevTools'), 'el arranque de desarrollo no mantiene otra ventana en memoria');
    assert(fireReload(contents, { key: 'F12', control: false }).prevented, 'F12 abre las herramientas bajo demanda');
    fireReload(contents, { key: 'F12', control: false });
    assert(dev.calls.filter((call) => call === 'toggleDevTools').length === 2, 'F12 también permite cerrarlas');
    for (const isMainFrame of [true, false]) {
      const details = { isMainFrame };
      let granted;
      dev.permissionRequest(contents, 'media', (value) => { granted = value; }, details);
      assert(granted === isMainFrame, 'permission request distinguishes the main frame from a child');
      assert(dev.permissionCheck(contents, 'clipboard-sanitized-write', dev.currentURL, details) === isMainFrame,
        'permission check distinguishes the main frame from a child');
    }
    assert(!dev.permissionCheck(contents, 'clipboard-read', dev.currentURL, { isMainFrame: true }), 'clipboard read stays denied');
    for (const channel of ['will-navigate', 'will-redirect']) {
      for (const [url, blocked] of [['http://localhost:5173/', false], ['http://localhost:51730/', true]]) {
        const event = { url, isMainFrame: true, prevented: false, preventDefault() { this.prevented = true; } };
        contents.emit(channel, event, url);
        assert(event.prevented === blocked, `${channel} checks the parsed origin and exact port`);
      }
    }
  } finally {
    timers.restore();
    evictModule('electron/window-manager.js');
  }
}

main().then(finish).catch((err) => {
  console.error(err);
  process.exit(1);
});
