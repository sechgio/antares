'use strict';

const { EventEmitter } = require('node:events');

const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'node:dns') {
    return { promises: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] } };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const { assert, finish, stubModule, installInertTimers } = require('./helpers/harness');

let failLoads = false;

function fakeContents(ses) {
  const contents = Object.assign(new EventEmitter(), {
    url: '',
    title: '',
    destroyed: false,
    isDestroyed() {
      return contents.destroyed;
    },
    getURL() {
      return contents.url;
    },
    getTitle() {
      return contents.title;
    },
    isLoading() {
      return false;
    },
    getZoomFactor() {
      return 1;
    },
    setZoomFactor() {},
    navigationHistory: { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} },
    setWindowOpenHandler() {},
    loadURL: async (next) => {
      if (failLoads) throw new Error('ERR_CONNECTION_RESET');
      contents.url = next;
      contents.title = next;
      ses.cookies.set(new URL(next).hostname, 'sid=1');
      ses.storage.add(new URL(next).origin);
    },
    reload() {},
    executeJavaScript: async () => ({
      url: contents.url,
      title: contents.title,
      text: contents.text || 'Hola',
      elements: contents.elements || [],
      time_origin: 1,
    }),
    executeJavaScriptInIsolatedWorld: async (world) => world === 1003 ? contents.executeJavaScript() : { url: contents.url, time_origin: 1 },
    debugger: Object.assign(new EventEmitter(), {
      isAttached: () => false,
      attach: () => {},
      sendCommand: async () => ({}),
    }),
    close() {
      if (!contents.destroyed) {
        contents.destroyed = true;
        contents.emit('destroyed');
      }
    },
  });
  return contents;
}

function makeElectronStub() {
  const instances = new Map();
  const views = [];
  const main = {
    isDestroyed: () => false,
    getContentSize: () => [1000, 700],
    destroy: () => {},
    on: () => {},
    showInactive: () => {},
    setIgnoreMouseEvents: () => {},
    webContents: { getZoomFactor: () => 1, send: () => {} },
    contentView: { addChildView: () => {}, removeChildView: () => {} },
  };
  stubModule('electron', {
    BrowserWindow: function () {
      return { ...main, webContents: { ...main.webContents } };
    },
    WebContentsView: function (opts) {
      const ses = opts.webPreferences.session;
      const view = {
        webContents: fakeContents(ses),
        partition: ses.partitionId,
        setBounds() {},
        setVisible() {},
        getBounds: () => ({ width: 1280, height: 860 }),
      };
      views.push(view);
      return view;
    },
    session: {
      fromPartition: (partition) => {
        if (!instances.has(partition)) {
          const created = {
            partitionId: partition,
            cookies: new Map(),
            storage: new Set(),
            cleared: 0,
            cacheCleared: 0,
            setPermissionRequestHandler() {},
            setPermissionCheckHandler() {},
            getUserAgent: () => 'Mozilla/5.0 Chrome/1 Electron/1',
            setUserAgent() {},
            webRequest: { onBeforeRequest() {} },
            on() {},
            clearStorageData: async () => {
              created.cleared += 1;
              created.cookies.clear();
              created.storage.clear();
            },
            clearCache: async () => {
              created.cacheCleared += 1;
            },
          };
          instances.set(partition, created);
        }
        return instances.get(partition);
      },
    },
  });
  stubModule('electron/window-manager.js', { getMainWindow: () => main });
  stubModule('electron/agent-browser-policy.js', {
    hostOf: (url) => {
      try {
        return new URL(url).hostname.toLowerCase();
      } catch {
        return '';
      }
    },
    isBlocked: (host) => host === 'bloqueado.example',
    isAlwaysAllowed: () => false,
  });
  return { instances, views };
}

async function rejects(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return null;
}

async function humanStep(browser, views) {
  const sessionId = 'verificacion-sintetica';
  const controller = new AbortController();
  const options = { sessionId, profileId: 'bot-verificador', signal: controller.signal };
  const started = performance.now();
  const previousViews = views.length;
  await browser.run('web_open', { url: 'https://publico.example/verificar' }, options);
  const view = views.at(-1);
  const approval = await browser.approvalContext(undefined, sessionId, options.profileId);
  let returned = false;
  const pending = browser.run('web_handover', {}, options).then((result) => {
    returned = true;
    return result;
  });
  await new Promise(setImmediate);
  const waiting = !returned;
  const waitStarted = performance.now();
  if (!browser.state().user_control) await browser.browserAction({ action: 'control', user: true, tab: 'agent' });
  view.webContents.text = 'Verificación completada · comprobante PRUEBA-42';
  view.webContents.elements = [
    { ref: '1', tag: 'input', label: 'Dato manual', value: 'PRUEBA-SECRETA' },
    { ref: '2', tag: 'a', label: 'Detalle', href: 'https://publico.example/recibo?test=PRUEBA-SECRETA' },
  ];
  await new Promise(setImmediate);
  await browser.browserAction({ action: 'control', user: false, tab: 'agent' });
  const humanWait = performance.now() - waitStarted;
  const result = await pending;
  const verified = waiting ? result.page : await browser.run('web_read', {}, options);
  console.log(JSON.stringify({
    scenario: 'B', browser_opens: views.length - previousViews, desktop_actions: 0,
    human_interventions: 1, duplicate_steps: 0, extra_page_reads: waiting ? 0 : 1,
    total_ms: performance.now() - started, human_wait_ms: humanWait,
  }));
  assert(waiting, 'la cesión espera al usuario en la llamada original');
  assert(verified?.text.includes('PRUEBA-42') && view === views.at(-1),
    'retomar verifica el comprobante en la misma pestaña sin repetir el paso humano');
  assert(!JSON.stringify(verified).includes('PRUEBA-SECRETA'), 'la lectura de retorno omite los valores ingresados por el usuario');
  const oldApproval = await rejects(browser.run('web_click', { ref: '1' }, { ...options, approvedContext: approval }));
  assert(oldApproval?.code === 'PAGE_CHANGED', 'la acción aprobada antes de la cesión requiere una aprobación nueva');
  browser.release(sessionId);
}

async function interruptedHumanSteps(browser, views) {
  for (const outcome of ['PAGE_CHANGED', 'HANDOVER_CANCELLED', 'HANDOVER_LOST']) {
    const controller = new AbortController();
    const options = { sessionId: 'prueba-interrumpida', profileId: 'bot-verificador', signal: controller.signal };
    await browser.run('web_open', { url: 'https://publico.example/verificar' }, options);
    const view = views.at(-1);
    const pending = rejects(browser.run('web_handover', {}, options));
    await new Promise(setImmediate);
    await browser.browserAction({ action: 'control', user: true, tab: 'agent' });
    if (outcome === 'PAGE_CHANGED') {
      const foreign = await browser.run('web_open', { url: 'https://otro.example' },
        { sessionId: 'otro-chat', profileId: 'otro-bot' });
      assert(foreign.url === 'https://otro.example' && !view.webContents.isDestroyed() && browser.state().active_tab === 'agent',
        'otro Bot puede navegar y mantiene visible la cesión activa');
      browser.release('otro-chat');
      await browser.navigate('open', 'https://publico.example/otro?code=PRUEBA-SECRETA', 'agent');
      await browser.browserAction({ action: 'control', user: false, tab: 'agent' });
    } else if (outcome === 'HANDOVER_CANCELLED') {
      controller.abort();
    } else {
      view.webContents.close();
    }
    const error = await pending;
    assert(error?.code === outcome && !error.message.includes('PRUEBA-SECRETA'), `${outcome} se informa sin exponer credenciales`);
    assert(!browser.handoverPending(options.sessionId) && !browser.state().user_control, 'la cesión libera el control');
    browser.release(options.sessionId);
    assert(view.webContents.isDestroyed(), 'se libera la partición efímera al cerrar el turno');
  }
}

async function parallelSurfaces(browser, views) {
  const a = { sessionId: 'parallel-a', profileId: 'bot-a', signal: new AbortController().signal };
  const b = { sessionId: 'parallel-b', profileId: 'bot-b', signal: new AbortController().signal };
  await browser.run('web_open', { url: 'https://uno.example/paso' }, a);
  const first = views.at(-1);
  await browser.run('web_open', { url: 'https://dos.example/paso' }, b);
  const second = views.at(-1);
  assert(first !== second && !first.webContents.isDestroyed(), 'abrir otra conversación conserva las dos páginas');
  const viewA = browser.state().tabs.find(({ url }) => url === 'https://uno.example/paso');
  const viewB = browser.state().tabs.find(({ url }) => url === 'https://dos.example/paso');
  assert(viewA && viewB && viewA.id !== viewB.id, 'cada página aparece con su propia pestaña en el panel');
  assert(viewA.role === 'conversation' && viewB.role === 'conversation', 'el estado identifica las superficies de conversación');
  first.webContents.emit('before-input-event', {}, { type: 'keyDown' });
  second.webContents.emit('before-input-event', {}, { type: 'keyDown' });
  browser.resetUserActivity(b.sessionId);
  const usage = new Map(browser.state().tabs.map((tab) => [tab.id, tab.busy_reason]));
  assert(usage.get(viewA.id) === 'user_input' && usage.get(viewB.id) === '', 'enviar a B solo libera su propia espera');
  browser.allowAgent(viewA.id);
  browser.allowAgent(viewB.id);
  const approved = await browser.approvalContext(undefined, a.sessionId, a.profileId);
  const handover = browser.run('web_handover', {}, a);
  await new Promise(setImmediate);
  await browser.browserAction({ action: 'control', user: true, tab: viewA.id });
  assert((await browser.run('web_read', {}, b)).url === 'https://dos.example/paso', 'la cesión de A deja navegar a B');
  assert((await rejects(browser.run('web_read', {}, a)))?.code === 'USER_CONTROL', 'solo A queda bajo control humano');
  const handoverB = browser.run('web_handover', {}, b);
  await new Promise(setImmediate);
  assert(browser.handoverPending(b.sessionId) && browser.state().active_tab === viewA.id,
    'la cesión de B no desplaza la pestaña que está usando el usuario');
  await browser.browserAction({ action: 'control', user: false, tab: viewA.id });
  await handover;
  assert(browser.handoverPending(b.sessionId), 'devolver A conserva la cesión de B');
  await browser.browserAction({ action: 'control', user: true, tab: viewB.id });
  await browser.browserAction({ action: 'control', user: false, tab: viewB.id });
  await handoverB;
  const stale = await rejects(browser.run('web_click', { ref: '1' }, { ...a, approvedContext: approved }));
  assert(stale?.code === 'PAGE_CHANGED', 'devolver A invalida la aprobación anterior de esa página');
  first.webContents.emit('console-message', { level: 'warn', message: 'solo conversación A' });
  second.webContents.emit('console-message', { level: 'warn', message: 'solo conversación B' });
  const results = await Promise.all([browser.run('web_console', {}, a), browser.run('web_console', {}, b)]);
  assert(results[0].messages.join().includes('solo conversación A') &&
    !results[1].messages.join().includes('solo conversación A'), 'la consola no cruza información entre páginas');
  browser.release(a.sessionId);
  assert(first.webContents.isDestroyed() && !second.webContents.isDestroyed(), 'liberar A solo cierra su superficie');
  browser.release(b.sessionId);
}

async function main() {
  const { instances, views } = makeElectronStub();
  const browser = require('../electron/agent-browser');
  const timers = installInertTimers();
  const realNow = Date.now;
  try {
    await parallelSurfaces(browser, views);
    views.length = 0;
    await humanStep(browser, views);
    await interruptedHumanSteps(browser, views);
    views.length = 0;
    instances.clear();
    const persistentBefore = instances.size;
    await browser.run('web_open', { url: 'https://publico.example' }, { sessionId: 'tarea-1' });
    const first = views[0];
    assert(
      first.partition.startsWith(browser.EPHEMERAL_PREFIX) &&
        !first.partition.startsWith('persist:') &&
        first.partition.includes('tarea-1'),
      'por defecto la tarea navega en una partición efímera en memoria',
    );
    const firstSession = instances.get(first.partition);
    assert(
      firstSession.cookies.size === 1 && firstSession.storage.size === 1,
      'el sitio deja cookies y almacenamiento en la partición',
    );
    assert(
      !instances.has(browser.PARTITION) && instances.size === persistentBefore + 1,
      'una tarea efímera no toca la partición persistente',
    );

    browser.release('tarea-1');
    await Promise.resolve();
    assert(first.webContents.isDestroyed(), 'terminar la tarea cierra la vista efímera');
    assert(
      firstSession.cleared === 1 &&
        firstSession.cacheCleared === 1 &&
        firstSession.cookies.size === 0 &&
        firstSession.storage.size === 0,
      'terminar la tarea borra cookies, almacenamiento y caché de la partición',
    );
    assert(browser.state().tabs[0].open === false, 'tras la tarea no queda página abierta del agente');

    await browser.run('web_open', { url: 'https://publico.example' }, { sessionId: 'tarea-1' });
    const second = views[1];
    assert(
      second.partition !== first.partition &&
        instances.get(second.partition).cookies.size === 1 &&
        firstSession.cookies.size === 0,
      'la siguiente tarea de la misma conversación arranca con otra partición limpia',
    );
    browser.release('tarea-1');

    failLoads = true;
    const loadError = await rejects(
      browser.run('web_open', { url: 'https://falla.example' }, { sessionId: 'tarea-2' }),
    );
    failLoads = false;
    const failed = views[2];
    assert(
      loadError && failed.partition.includes('tarea-2'),
      'un fallo de carga ocurre dentro de la partición efímera',
    );
    browser.release('tarea-2');
    const failedSession = instances.get(failed.partition);
    assert(
      failed.webContents.isDestroyed() && failedSession.cleared === 1 && failedSession.cacheCleared === 1,
      'la partición se limpia y la vista se cierra aunque la tarea terminara con error',
    );

    const blocked = await rejects(
      browser.run('web_open', { url: 'https://bloqueado.example' }, { sessionId: 'tarea-3' }),
    );
    assert(blocked && /bloqueado/.test(blocked.message), 'los dominios bloqueados siguen bloqueados en modo efímero');

    await browser.run('web_open', { url: 'https://cuenta.example', mode: 'persistent' }, { sessionId: 'tarea-4' });
    const persistent = views[views.length - 1];
    assert(persistent.partition === browser.PARTITION, 'mode=persistent usa la partición persistente de siempre');
    browser.release('tarea-4');
    const persistentSession = instances.get(browser.PARTITION);
    assert(
      !persistent.webContents.isDestroyed() && persistentSession.cleared === 0 && persistentSession.cookies.size === 1,
      'terminar una tarea persistente conserva la vista, las cookies y el almacenamiento',
    );
    assert((await browser.run('web_read', {}, { sessionId: 'tarea-4' })).text === 'Hola',
      'la misma conversación puede seguir leyendo en el siguiente turno');
    browser.release('tarea-4');
    const foreignPersistent = await rejects(browser.run('web_read', {}, { sessionId: 'tarea-5' }));
    assert(foreignPersistent && /no tiene ninguna página abierta/.test(foreignPersistent.message),
      'otra conversación no puede leer la pestaña persistente tras liberarse el turno');
    assert(await rejects(browser.approvalContext(undefined, 'tarea-5')),
      'la aprobación tampoco puede usar el contexto de la pestaña de otra conversación');

    await browser.run(
      'web_open',
      { url: 'https://cuenta.example' },
      { sessionId: 'tarea-5', browserMode: 'persistent' },
    );
    assert(
      views[views.length - 1] !== persistent && views[views.length - 1].partition === browser.PARTITION && !persistent.webContents.isDestroyed()
        && persistentSession.cleared === 0 && persistentSession.cookies.size === 1,
      'otra conversación abre una vista nueva y conserva la partición persistente',
    );
    browser.release('tarea-5');

    const forced = await rejects(
      browser.run(
        'web_open',
        { url: 'https://cuenta.example', mode: 'persistent' },
        { sessionId: 'tarea-6', profileId: 'bot-6', browserMode: 'ephemeral' },
      ),
    );
    assert(forced && forced.code === 'BROWSER_MODE', 'un perfil ephemeral rechaza pedir el navegador persistente');
    await browser.run(
      'web_open',
      { url: 'https://publico.example' },
      { sessionId: 'tarea-6', profileId: 'bot-6', browserMode: 'ephemeral' },
    );
    assert(views[views.length - 1].partition.startsWith(browser.EPHEMERAL_PREFIX) &&
      !instances.has('persist:antares-agent-bot-6'), 'un perfil ephemeral navega en memoria');
    browser.release('tarea-6');

    const opened = [];
    for (let index = 0; index < browser.MAX_EPHEMERAL_SESSIONS; index += 1) {
      await browser.run('web_open', { url: `https://sitio${index}.example` }, { sessionId: `simultanea-${index}` });
      opened.push(views[views.length - 1]);
    }
    assert(
      new Set(opened.map((view) => view.partition)).size === browser.MAX_EPHEMERAL_SESSIONS,
      'cada sesión simultánea tiene su propia partición',
    );
    assert(
      instances.get(opened[1].partition).cookies.has('sitio1.example') &&
        !instances.get(opened[1].partition).cookies.has('sitio0.example'),
      'las sesiones efímeras no comparten cookies entre sí',
    );
    const limited = await rejects(
      browser.run('web_open', { url: 'https://extra.example' }, { sessionId: 'simultanea-extra' }),
    );
    assert(limited && limited.code === 'EPHEMERAL_LIMIT', 'hay un límite de sesiones efímeras simultáneas');
    const own = await browser.run('web_read', {}, { sessionId: 'simultanea-0' });
    const foreign = await rejects(browser.run('web_read', {}, { sessionId: 'sin-superficie' }));
    assert(
      own.url === 'https://sitio0.example' && foreign && !opened[1].webContents.isDestroyed(),
      'cada sesión lee su página efímera y una sesión nueva no puede leer páginas ajenas',
    );
    for (let index = 0; index < browser.MAX_EPHEMERAL_SESSIONS; index += 1) browser.release(`simultanea-${index}`);
    assert(
      opened.every((view) => instances.get(view.partition).cleared === 1),
      'liberar las sesiones limpia cada partición',
    );
    await browser.run('web_open', { url: 'https://extra.example' }, { sessionId: 'simultanea-extra' });
    assert(views[views.length - 1].partition.includes('simultanea-extra'), 'al liberar sesiones vuelve a haber hueco');

    await browser.run('web_handover', {}, { sessionId: 'simultanea-extra' });
    const handed = views[views.length - 1];
    browser.release('simultanea-extra');
    assert(
      !handed.webContents.isDestroyed() && instances.get(handed.partition).cleared === 0,
      'mientras el usuario tiene el control, la sesión efímera sigue abierta',
    );
    browser.close();
    assert(
      handed.webContents.isDestroyed() && instances.get(handed.partition).cleared === 1,
      'cerrar el navegador limpia también las sesiones efímeras pendientes',
    );

    Date.now = realNow;
    await browser.navigate('open', 'https://usuario.example', 'agent');
    assert(
      views[views.length - 1].partition === browser.PARTITION,
      'abrir la pestaña del agente desde la interfaz sigue usando la partición persistente',
    );
  } finally {
    Date.now = realNow;
    timers.restore();
    browser.close();
  }
}

main().then(
  () => finish(),
  (err) => {
    console.error('[FAIL]', err);
    process.exit(1);
  },
);
