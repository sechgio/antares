'use strict';

const preview = require('./agent-preview');
const { randomUUID } = require('node:crypto');
const {
  redactUrlSecrets,
  browserError,
  localTarget,
  permitted,
  normalizeUrl,
  requestAllowed,
} = require('./agent-browser-url');
const {
  PARTITION,
  USER_PARTITION,
  dropAgentView,
  disposeEphemeral,
  discardPartition,
  prepareSession,
  alive,
  cancelSessionDownload,
  closePartitions,
  profileKeyFor,
  persistentPartition,
  profileCleanup,
  ephemeralPartition,
  sessionForPartition,
  waitForClosingPartition,
  cancelPartitionDownload,
} = require('./agent-browser-partitions');
const { domReadyAt, load, settle, ensureDebugger } = require('./agent-browser-page');
const { observeDiagnostics } = require('./agent-browser-diagnostics');

const { clampBounds, createViewport } = require('./agent-browser-viewport-host');
const USER_CONTROL_ERROR =
  'El usuario tiene el control del navegador ahora mismo; espera a que te lo devuelva o pídeselo';
const USER_BUSY_ERROR =
  'El usuario está usando el navegador en este momento; espera unos segundos antes de volver a actuar en la página';

const USER_INPUT_GRACE_MS = 5_000;

const AGENT_TAB = 'agent';
const USER_TAB = 'user';
const MAX_USER_TABS = 8;
const MAX_AGENT_SURFACES = 8;
const AGENT_LEASE_MS = 10 * 60_000;

let activeTab = AGENT_TAB;
let order = [AGENT_TAB, USER_TAB];
let tabSeq = 0;
let agentOwner = null;
const tabs = new Map();
const viewport = createViewport(tabs);
const pendingMouseInputs = new Set();
const controlEpochs = new WeakMap();

let engineChoice = null;
let engineLink = null;
let engineShutdown = Promise.resolve();

function userControlError() {
  return browserError(USER_CONTROL_ERROR, 'USER_CONTROL', { retryable: false, recoverable: true });
}

function userBusyError(retryAfterMs) {
  return browserError(USER_BUSY_ERROR, 'USER_BUSY', {
    retryable: true,
    recoverable: true,
    retryAfterMs: Math.max(0, Math.round(Number(retryAfterMs) || 0)),
  });
}

function busyRemaining(tab) {
  return tab ? Math.max(0, tab.lastUserInputAt + USER_INPUT_GRACE_MS - Date.now()) : 0;
}

function controlIsHeld(tab) {
  return !!(tab?.userControl || tab?.handover);
}

function leaseExpired(tab, now) {
  return !tab?.handover && now - agentOwner.at >= AGENT_LEASE_MS;
}

function ownedSurface(sessionId) {
  if (sessionId) return [...tabs.values()].find((tab) => tab.sessionId === sessionId);
}

function agentSurface(sessionId) {
  const primary = tabs.get(AGENT_TAB);
  if (!sessionId || engineChoice) return primary;
  return ownedSurface(sessionId) ?? (primary?.sessionId ? undefined : primary);
}

function isAgentSurface(tab) {
  return tab.id === AGENT_TAB || Boolean(tab.sessionId);
}

function acquireAgent(sessionId, usesCurrentTab) {
  if (!sessionId) return;
  const tab = tabs.get(AGENT_TAB);
  const now = Date.now();
  if (!agentOwner || agentOwner.sessionId === sessionId || leaseExpired(tab, now)) {
    if (usesCurrentTab && tab?.sessionId && tab.sessionId !== sessionId) current(AGENT_TAB, sessionId);
    agentOwner = { sessionId, at: now };
    return;
  }
  throw browserError(
    'Otra conversación está usando el navegador del agente; espera a que termine o pide al usuario que cierre esa tarea',
    'BROWSER_BUSY',
    {
      retryable: false,
      recoverable: true,
      retryAfterMs: Math.max(0, AGENT_LEASE_MS - (now - agentOwner.at)),
    },
  );
}

function release(sessionId) {
  const tab = ownedSurface(sessionId);
  if (tab?.handover) cancelControl(tab);
  disposeEphemeral(sessionId, tab);
  pruneEmptySurface(tab);
  cancelSessionDownload(sessionId);
  if (agentOwner?.sessionId === sessionId) agentOwner = null;
}

function switchAgentPartition(tab, partition) {
  if ((tab.partition || PARTITION) === partition) return;
  dropAgentView(tab);
  tab.partition = partition;
}

function bindAgentSurface(sessionId, profileKey, label, partition) {
  let tab = agentSurface(sessionId);
  if (!tab && tabs.has(AGENT_TAB)) {
    if (order.filter((id) => isAgentSurface(tabs.get(id) || { id })).length >= MAX_AGENT_SURFACES) {
      throw browserError('Cierra una pestaña de agente antes de abrir otra', 'SURFACE_LIMIT', { recoverable: true });
    }
    const id = `tab-${++tabSeq}`;
    order = [...order, id];
    tab = tabEntry(id);
  }
  tab ??= tabEntry(AGENT_TAB);
  configureSurface(tab, sessionId, profileKey, partition);
  if (sessionId) tab.sessionId = sessionId;
  if (label) tab.label = label;
  tab.profileKey = profileKey;
  return tab;
}

function configureSurface(tab, sessionId, profileKey, partition) {
  if ((tab.sessionId && sessionId && tab.sessionId !== sessionId) ||
      (hasExternalEngine() && !externalEngineIsSession() && (tab.profileKey || null) !== profileKey)) {
    dropAgentView(tab);
    if (alive(tab.external)) tab.external.close();
    tab.external = null;
    tab.opening = null;
  }
  if (partition) switchAgentPartition(tab, partition);
}

function tabContents(tab) {
  if (tab && alive(tab.external)) return tab.external;
  return tab && tab.view && alive(tab.view.webContents) ? tab.view.webContents : null;
}

function tabState(id) {
  const tab = tabs.get(id);
  const contents = tabContents(tab);
  const remaining = tab && !tab.userControl ? busyRemaining(tab) : 0;
  const role = tabRole(id, tab);
  return {
    id,
    role,
    label: tabLabel(role, tab),
    open: !!contents,
    url: contents ? contents.getURL() : '',
    title: contents ? contents.getTitle() : '',
    loading: contents ? contents.isLoading() : false,
    can_go_back: contents ? contents.navigationHistory.canGoBack() : false,
    can_go_forward: contents ? contents.navigationHistory.canGoForward() : false,
    user_control: !!(tab && tab.userControl),
    busy_until: remaining > 0 ? Date.now() + remaining : 0,
    busy_reason: controlIsHeld(tab) ? 'control' : remaining > 0 ? 'user_input' : '',
    active: id === activeTab,
  };
}

function tabRole(id, tab) {
  if (tab?.sessionId && !engineChoice) return 'conversation';
  return id === AGENT_TAB ? 'agent' : 'user';
}

function tabLabel(role, tab) {
  if (role === 'conversation') return `Agente · ${tab.label || tab.sessionId}`;
  return role === 'agent' ? 'Agente' : 'Nueva pestaña';
}

function visibleTabs() {
  return order.filter(id => !tabs.get(id)?.preparing);
}

function state() {
  const current = tabState(activeTab);
  return {
    open: current.open,
    url: current.url,
    title: current.title,
    loading: current.loading,
    can_go_back: current.can_go_back,
    can_go_forward: current.can_go_forward,
    docked: viewport.docked,
    user_control: current.user_control,
    busy_until: current.busy_until,
    busy_reason: current.busy_reason,
    active_tab: activeTab,
    tabs: visibleTabs().map((id) => tabState(id)),
    engine: engineChoice ? { id: engineChoice, label: require('./agent-browser-engines').label(engineChoice) } : null,
  };
}

function notify(reason) {
  try {
    const win = require('./window-manager').getMainWindow();
    if (alive(win)) win.webContents.send('ipc-notify', 'agent.browser', { ...state(), reason });
  } catch { console.warn('No se pudo notificar el estado del navegador.'); }
}

function noteUserInput(tab) {
  if (!tab || tab.userControl) return;
  tab.lastUserInputAt = Date.now();
  if (tab.lastUserInputAt - tab.lastBusyNotifyAt < 500) return;
  tab.lastBusyNotifyAt = tab.lastUserInputAt;
  notify('busy');
}

function tabEntry(id) {
  let tab = tabs.get(id);
  if (!tab) {
    tab = { id, view: null, parent: null, userControl: false, lastUserInputAt: 0, lastBusyNotifyAt: 0 };
    tabs.set(id, tab);
  }
  return tab;
}

function observe(tab, contents) {
  if (isAgentSurface(tab)) {
    const renewEpoch = () => controlEpochs.set(contents, { page_control_epoch: randomUUID() });
    renewEpoch();
    contents.on('did-navigate', renewEpoch);
    observeDiagnostics(contents);
  }
  contents.on('did-start-loading', () => domReadyAt.delete(contents));
  contents.on('dom-ready', () => domReadyAt.set(contents, Date.now()));
  for (const event of [
    'did-navigate',
    'did-navigate-in-page',
    'page-title-updated',
    'did-start-loading',
    'did-stop-loading',
  ]) {
    contents.on(event, () => {
      if (!tab.preparing) notify('page');
    });
  }
}

function ensureTab(id) {
  const tab = tabEntry(id);
  if (tab.view && alive(tab.view.webContents)) return tab;
  const electron = require('electron');
  const ses = prepareSession(electron, isAgentSurface(tab) ? tab.partition || PARTITION : USER_PARTITION, tabs);
  tab.view = new electron.WebContentsView({
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  const ownedView = tab.view;
  tab.parent = null;
  const contents = tab.view.webContents;
  require('./agent-living-ui').preventNavigation(contents);
  contents.setWindowOpenHandler(({ url }) => {
    if (permitted(url, tab.sessionId)) setImmediate(() => contents.loadURL(url).catch(() => console.warn('No se pudo abrir el enlace de la ventana emergente.')));
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!permitted(url, tab.sessionId)) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (!permitted(url, tab.sessionId)) event.preventDefault();
  });
  const userInput = (_event, input) => {
    if (input.type === 'mouseDown') {
      const own = [...pendingMouseInputs].find(
        (pending) =>
          pending.contents === contents &&
          Math.round(pending.x) === Math.round(input.x) &&
          Math.round(pending.y) === Math.round(input.y) &&
          pending.button === input.button &&
          pending.clickCount === input.clickCount,
      );
      if (own) {
        pendingMouseInputs.delete(own);
        return;
      }
    }
    if (['mouseDown', 'mouseWheel', 'keyDown', 'rawKeyDown'].includes(input.type)) noteUserInput(tab);
  };
  contents.on('before-input-event', userInput);
  contents.on('before-mouse-event', userInput);
  contents.on('input-event', (event, input) => {
    if (input.type === 'mouseWheel') userInput(event, input);
  });
  observe(tab, contents);
  contents.once('destroyed', () => {
    for (const pending of [...pendingMouseInputs]) {
      if (pending.contents === contents) pendingMouseInputs.delete(pending);
    }
    const current = tabs.get(id);
    if (current && current.view === ownedView) {
      current.view = null;
      current.parent = null;
      current.userControl = false;
      current.lastUserInputAt = 0;
      current.lastBusyNotifyAt = 0;
    }
    notify(order.some((tabId) => tabContents(tabs.get(tabId))) ? 'page' : 'closed');
  });
  viewport.mount(activeTab);
  return tab;
}

function dock(bounds, hidden = false) {
  viewport.dock(activeTab, bounds, hidden);
  return state();
}

function setUserControl(value, id = activeTab) {
  if (!order.includes(id)) throw new Error(`Pestaña no válida: ${id}`);
  if (!value && !tabs.has(id)) return state();
  updateControl(tabEntry(id), value);
  notify('control');
  return state();
}

function updateControl(tab, value, resetActivity = false) {
  const returning = tab.userControl && !value;
  const contents = tabContents(tab);
  if (value && !tab.userControl && contents) controlEpochs.set(contents, { page_control_epoch: randomUUID() });
  tab.userControl = !!value;
  if (returning || resetActivity) {
    tab.lastUserInputAt = 0;
    tab.lastBusyNotifyAt = 0;
  }
  if (returning) tab.handover?.resume();
}

function cancelControl(tab) {
  tab.handover?.lose();
  delete tab.handover;
  updateControl(tab, false, true);
}

function allowAgent(id = activeTab) {
  if (!order.includes(id)) throw new Error(`Pestaña no válida: ${id}`);
  const tab = tabs.get(id);
  if (tab) updateControl(tab, false, true);
  notify('control');
  return state();
}

function handoverPending(sessionId) {
  return Boolean(ownedSurface(sessionId)?.handover);
}

async function waitForHandover(tab, contents, signal, verify) {
  const lost = () => browserError(
    'Se perdió la pestaña. Conserva lo ya confirmado y deja pendiente el paso manual.',
    'HANDOVER_LOST',
  );
  const cancelled = () => browserError(
    'Se canceló la cesión. El paso manual quedó sin verificar.',
    'HANDOVER_CANCELLED',
  );
  if (signal.aborted) throw cancelled();
  let handover, onAbort;
  try {
    await new Promise((resolve, reject) => {
      handover = { resume: resolve, lose: () => reject(lost()) };
      onAbort = () => reject(cancelled());
      tab.handover = handover;
      contents.once('destroyed', handover.lose);
      signal.addEventListener('abort', onAbort, { once: true });
      if (!controlIsHeld(tabs.get(activeTab))) activateTab(tab.id);
      notify('agent-open');
    });
    if (signal.aborted) throw cancelled();
    if (tabContents(tab) !== contents || !alive(contents)) throw lost();
    return await verify();
  } finally {
    contents.removeListener('destroyed', handover.lose);
    signal.removeEventListener('abort', onAbort);
    if (tab.handover === handover) {
      delete tab.handover;
      updateControl(tab, false, true);
      notify('control');
    }
  }
}

function resetUserActivity(sessionId) {
  const tab = ownedSurface(sessionId);
  if (!tab) return;
  tab.lastUserInputAt = 0;
  tab.lastBusyNotifyAt = 0;
  notify('page');
}

function activateTab(id) {
  if (!visibleTabs().includes(id)) throw new Error(`Pestaña no válida: ${id}`);
  activeTab = id;
  viewport.mount(activeTab);
  notify('page');
  return state();
}

function engines() {
  const available = require('./agent-browser-engines')
    .detect()
    .map(({ id, label }) => ({ id, label }));
  return { engine: engineChoice, available };
}

function confirmSessionAttach() {
  const { dialog } = require('electron');
  if (!dialog || typeof dialog.showMessageBox !== 'function') return Promise.resolve(true);
  const win = require('./window-manager').getMainWindow();
  return dialog
    .showMessageBox(win && !win.isDestroyed() ? win : undefined, {
      type: 'question',
      buttons: ['Adjuntar mi sesión', 'Cancelar'],
      defaultId: 1,
      cancelId: 1,
      title: 'Mi sesión de Chrome',
      message: '¿Quieres que el agente navegue con tu sesión de Chrome?',
      detail:
        'El agente usará tus cookies y sesión activa de Chrome. Abrir un dominio que no esté en ' +
        '«Permitir siempre» pedirá tu aprobación en cada caso. Puedes volver al navegador integrado cuando quieras.',
    })
    .then((response) => response && response.response === 0);
}

function setEngine(id) {
  const next = !id || id === 'integrado' ? null : String(id);
  if (
    next &&
    !require('./agent-browser-engines')
      .detect()
      .some((engine) => engine.id === next)
  ) {
    throw browserError('Ese navegador no está instalado en este equipo', 'ENGINE_MISSING');
  }
  if (next === engineChoice) return state();
  if (next && require('./agent-browser-engines').isSession(next)) {
    return confirmSessionAttach().then((confirmed) => {
      if (!confirmed)
        throw browserError(
          'No se adjuntó la sesión de Chrome: el agente sigue en su navegador',
          'SESSION_CONFIRM_DENIED',
        );
      return applyEngine(next);
    });
  }
  return applyEngine(next);
}

function applyEngine(next) {
  if (next === engineChoice) return state();
  for (const tab of [...tabs.values()].filter(isAgentSurface)) discardSurface(tab);
  detachEngine();
  agentOwner = null;
  engineChoice = next;
  notify('page');
  return state();
}

function detachEngine() {
  if (!engineLink) return;
  const { ready } = engineLink;
  engineLink = null;
  engineShutdown = ready.then(
    (link) => link.close(),
    () => console.warn('Falló el inicio del motor que se intentó desconectar.'),
  );
}

async function clearProfileStorage(profileId) {
  const profileKey = profileKeyFor(profileId);
  if (!profileKey) return;
  if (profileCleanup.has(profileKey)) return profileCleanup.get(profileKey);
  const partition = persistentPartition(profileKey);
  const cleanup = Promise.resolve()
    .then(async () => {
      for (const tab of tabs.values()) {
        if (tab.profileKey === profileKey || tab.partition === partition) discardSurface(tab);
      }
      if (engineLink?.profileKey === profileKey) detachEngine();
      cancelPartitionDownload(partition);
      const cleared = await Promise.allSettled([
        waitForClosingPartition(partition).then(() => {
          const ses = sessionForPartition(partition) || require('electron').session.fromPartition(partition);
          return ses.clearStorageData();
        }),
        engineShutdown.then(() => require('./agent-browser-engines').clearProfileStorage(profileKey)),
      ]);
      if (cleared.some(({ status }) => status === 'rejected')) {
        throw new Error('No se pudo limpiar el almacenamiento del navegador de este agente');
      }
    })
    .finally(() => profileCleanup.delete(profileKey));
  profileCleanup.set(profileKey, cleanup);
  return cleanup;
}

function sessionOpenContext(params = {}) {
  if (!require('./agent-browser-engines').isSession(engineChoice)) return null;
  let url;
  try {
    if (localTarget(params.url) !== null) return null;
    url = normalizeUrl(params.url);
  } catch {
    return null;
  }
  const policy = require('./agent-browser-policy');
  const domain = policy.hostOf(url);
  if (domain && policy.isAlwaysAllowed(domain)) return null;
  return { page_url: url, domain, policy_blocked: policy.isBlocked(domain) };
}

async function agentTab(id) {
  if (!engineChoice) return ensureTab(id);
  const tab = tabEntry(AGENT_TAB);
  if (alive(tab.external)) return tab;
  if (tab.opening) return tab.opening;
  const opening = openExternal(tab);
  tab.opening = opening;
  try {
    return await opening;
  } finally {
    if (tab.opening === opening) tab.opening = null;
  }
}

async function openExternal(tab) {
  const choice = engineChoice;
  const engines = require('./agent-browser-engines');
  const profileKey = engines.isSession(choice) ? null : tab.profileKey || null;
  if (engineLink && engineLink.profileKey !== profileKey) detachEngine();
  if (!engineLink) {
    const ready = engineShutdown.then(() => engines.launch(choice, { profileKey }));
    const pending = { profileKey, ready };
    engineLink = pending;
    ready.then(
      (link) =>
        link.onExit(() => {
          if (engineLink === pending) detachEngine();
        }),
      () => {
        if (engineLink === pending) engineLink = null;
      },
    );
  }
  const pending = engineLink;
  const sessionId = tab.sessionId;
  const link = await pending.ready;
  let contents = null;
  const opened = await link.openTab({
    allow: requestAllowed,
    onPopup: (url) => {
      if (contents && permitted(url)) contents.loadURL(url).catch(() => console.warn('No se pudo cargar la dirección solicitada.'));
    },
  });
  if (!externalOpeningIsCurrent(tab, sessionId, pending)) {
    opened.close();
    throw browserError('El navegador del agente cambió mientras se abría; vuelve a intentarlo', 'ENGINE_CHANGED', {
      recoverable: true,
    });
  }
  contents = opened;
  tab.external = contents;
  observe(tab, contents);
  contents.once('destroyed', () => {
    if (tab.external === contents) tab.external = null;
    notify(order.some((tabId) => tabContents(tabs.get(tabId))) ? 'page' : 'closed');
  });
  return tab;
}

function externalOpeningIsCurrent(tab, sessionId, link) {
  return engineLink === link && tabs.get(tab.id) === tab && tab.sessionId === sessionId;
}

function reserveTab() {
  if (order.filter((id) => !isAgentSurface(tabs.get(id) || { id })).length >= MAX_USER_TABS) {
    throw new Error(`Puedes tener hasta ${MAX_USER_TABS} pestañas abiertas; cierra una antes de abrir otra`);
  }
  const id = `tab-${++tabSeq}`;
  order = [...order, id];
  return id;
}

function newTab() {
  return activateTab(reserveTab());
}

function removeTab(id) {
  tabs.delete(id);
  if (id === AGENT_TAB) return;
  if (activeTab === id) {
    const visible = visibleTabs();
    const index = visible.indexOf(id);
    activeTab = visible[index + 1] || visible[index - 1];
  }
  order = order.filter((tabId) => tabId !== id);
}

function pruneEmptySurface(tab) {
  if (!tab || tab.partition || tabContents(tab) || tab.opening) return;
  preview.releaseLocalPreview(tab.sessionId);
  removeTab(tab.id);
  viewport.mount(activeTab);
  notify('page');
}

function discardSurface(tab) {
  cancelControl(tab);
  discardPartition(tab.sessionId, tab);
  cancelSessionDownload(tab.sessionId);
  dropAgentView(tab);
  if (alive(tab.external)) tab.external.close();
  tab.external = null;
  tab.opening = null;
  tab.partition = null;
  pruneEmptySurface(tab);
}

function closeConversationSurface(sessionId) {
  const tab = ownedSurface(sessionId);
  if (tab) discardSurface(tab);
  else release(sessionId);
  if (agentOwner?.sessionId === sessionId) agentOwner = null;
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!order.includes(id) || (id === AGENT_TAB && (!tab?.sessionId || engineChoice))) throw new Error(`Pestaña no válida: ${id}`);
  if (tab?.sessionId) {
    discardSurface(tab);
    return state();
  }
  removeTab(id);
  tab?.releasePreview?.();
  if (tab && tab.view) {
    if (alive(tab.parent)) tab.parent.contentView.removeChildView(tab.view);
    if (alive(tab.view.webContents)) tab.view.webContents.close();
  }
  viewport.mount(activeTab);
  notify('page');
  return state();
}

async function navigate(action, url, id = activeTab) {
  if (action === 'open') {
    const tab = id === AGENT_TAB ? await agentTab(id) : ensureTab(id);
    await load(tabContents(tab), normalizeUrl(url));
    return state();
  }
  const contents = current(id);
  if (action === 'back' && contents.navigationHistory.canGoBack()) await contents.navigationHistory.goBack();
  else if (action === 'forward' && contents.navigationHistory.canGoForward()) await contents.navigationHistory.goForward();
  else if (action === 'reload') await contents.reload();
  return state();
}

async function openPreviewTab(createUrl, releaseUrl, announce = true) {
  const previous = activeTab;
  const id = reserveTab();
  if (announce) activateTab(id);
  else tabEntry(id).preparing = true;
  try {
    const url = await createUrl();
    if (!order.includes(id)) {
      releaseUrl(url);
      return state();
    }
    const entry = tabEntry(id);
    entry.releasePreview = () => releaseUrl(url);
    const tab = ensureTab(id);
    if (announce) notify('agent-open');
    const contents = tab.view.webContents;
    await load(contents, url);
    if (tab.preparing && alive(contents) && contents.isLoading()) await settle(contents);
    if (tab.preparing && tabs.get(id) === tab) {
      tab.preparing = false;
      if (activeTab === previous) return activateTab(id);
      notify('page');
    }
    return state();
  } catch (error) {
    if (order.includes(id)) {
      const restore = activeTab === id && order.includes(previous);
      closeTab(id);
      if (restore) activateTab(previous);
    }
    throw error;
  }
}

async function openHtml(filename, sessionId) {
  const html = await preview.htmlPreview(filename, sessionId);
  const existing = visibleTabs().find(id => html.matches(tabContents(tabs.get(id))?.getURL()));
  if (existing) return activateTab(existing);
  return openPreviewTab(html.createUrl, preview.releasePage, false);
}

function openPage(page, colorScheme) {
  return openPreviewTab(() => preview.openPage(page, colorScheme), preview.releasePage);
}

function openDocument(file, sha256) {
  return openPreviewTab(() => preview.openDocument(file, sha256), preview.releaseDocument);
}

function matchesProfile(tab, sessionId, profileKey) {
  if (!profileKey) return true;
  if (engineChoice) return externalEngineIsSession() || engineLink?.profileKey === profileKey;
  const ephemeral = ephemeralPartition(sessionId);
  return tab?.partition === persistentPartition(profileKey) || Boolean(ephemeral && tab?.partition === ephemeral);
}

function current(id = AGENT_TAB, sessionId, profileKey) {
  const tab = sessionId ? agentSurface(sessionId) : tabs.get(id);
  const wrongConversation = sessionId && tab?.sessionId && tab.sessionId !== sessionId;
  const contents = wrongConversation || !matchesProfile(tab, sessionId, profileKey) ? null : tabContents(tab);
  if (!contents)
    throw new Error(
      id === AGENT_TAB
        ? 'El navegador del agente no tiene ninguna página abierta; usa web_open'
        : 'Esta pestaña no tiene ninguna página abierta',
    );
  return contents;
}

async function approvalContext(contents, sessionId, profileId) {
  contents ??= current(AGENT_TAB, sessionId, profileKeyFor(profileId));
  const page = await contents.executeJavaScriptInIsolatedWorld(
    1001,
    [
      {
        code: '({ url: location.href, time_origin: performance.timeOrigin })',
      },
    ],
    true,
  );
  return {
    page_url: page.url,
    page_time_origin: page.time_origin,
    ...controlEpochs.get(contents),
  };
}

async function assertInteraction(input) {
  if (input.signal?.aborted) {
    throw browserError('La tarea se detuvo', 'ABORTED', { uncertain: input.sent });
  }
  const agent = input.tab;
  let samePage = false;
  let sameControl = false;
  try {
    const page = await approvalContext(input.contents);
    samePage =
      tabContents(agent) === input.contents &&
      page.page_url === input.expected.page_url &&
      page.page_time_origin === input.expected.page_time_origin;
    sameControl = page.page_control_epoch === input.expected.page_control_epoch;
  } catch { console.warn('No se pudo verificar el control de la página. Se descartó la operación.'); }
  const control = controlIsHeld(agent);
  const remaining = busyRemaining(agent);
  const changed = !samePage || controlReturned(control, sameControl);
  if (!changed && !control && remaining === 0) return;
  const error = changed
    ? browserError(
        'La página cambió o ya no se puede comprobar; vuelve a leerla con web_read y solicita una nueva aprobación',
        'PAGE_CHANGED',
        { recoverable: true },
      )
    : control
      ? userControlError()
      : userBusyError(remaining);
  if (input.sent) error.uncertain = true;
  throw error;
}

function controlReturned(control, sameControl) {
  return !control && !sameControl;
}

async function capture(id = activeTab) {
  const contents = tabContents(tabs.get(id));
  if (!contents) throw browserError('No hay ninguna página abierta para anotar', 'NO_PAGE');
  let image;
  try {
    await ensureDebugger(contents);
    const shot = await contents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true });
    image = require('electron').nativeImage.createFromBuffer(Buffer.from(String(shot.data || ''), 'base64'));
    const size = image.getSize();
    if (!size.width || !size.height) throw new Error('CDP devolvió una imagen vacía');
  } catch {
    image = await contents.capturePage();
  }
  const { width, height } = image.getSize();
  if (!width || !height) throw browserError('No se pudo capturar la página para anotar', 'CAPTURE_FAILED');
  return {
    png_base64: image.toPNG().toString('base64'),
    width,
    height,
    url: redactUrlSecrets(contents.getURL()),
    title: contents.getTitle(),
  };
}

const INSPECT = (x, y) => `(() => {
  const el = document.elementFromPoint(${x} * innerWidth, ${y} * innerHeight);
  if (!el || el === document.documentElement || el === document.body) return null;
  const part = (node) => {
    if (node.id) return '#' + CSS.escape(node.id);
    const tag = node.tagName.toLowerCase();
    const same = node.parentElement ? [...node.parentElement.children].filter((child) => child.tagName === node.tagName) : [];
    return same.length > 1 ? tag + ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : tag;
  };
  const path = [];
  for (let node = el; node && node.nodeType === 1 && path.length < 5; node = node.parentElement) {
    path.unshift(part(node));
    if (node.id) break;
  }
  const link = el.closest('a[href]');
  const r = el.getBoundingClientRect();
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id || '',
    classes: String(el.getAttribute('class') || '').trim().split(/\\s+/).filter(Boolean).slice(0, 6),
    selector: path.join(' > '),
    role: el.getAttribute('role') || '',
    label: String(el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || '').slice(0, 120),
    text: String(el.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 200),
    href: link ? String(link.href).slice(0, 300) : '',
    box: { x: r.left / innerWidth, y: r.top / innerHeight, width: r.width / innerWidth, height: r.height / innerHeight },
  };
})()`;

async function inspect(x, y, id = activeTab) {
  const contents = tabContents(tabs.get(id));
  if (!contents) throw browserError('No hay ninguna página abierta para inspeccionar', 'NO_PAGE');
  const point = [Number(x), Number(y)];
  if (!point.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) throw new Error('Punto no válido');
  return contents.executeJavaScriptInIsolatedWorld(1002, [{ code: INSPECT(...point) }], true);
}

function reloadPreview(scope) {
  const contents = tabContents(agentSurface(scope));
  if (contents && preview.owns(contents.getURL(), false, scope)) Promise.resolve(contents.reload()).catch(() => console.warn('No se pudo recargar la vista previa.'));
}

function close() {
  for (const tab of tabs.values()) {
    cancelControl(tab);
    dropAgentView(tab);
  }
  closePartitions();
  if (engineLink) {
    engineLink.ready
      .then((link) => link.close())
      .catch(() => console.warn('No se pudo cerrar el navegador del agente.'));
  }
  engineLink = null;
  engineChoice = null;
  viewport.close();
  tabs.clear();
  activeTab = AGENT_TAB;
  order = [AGENT_TAB, USER_TAB];
  tabSeq = 0;
  agentOwner = null;
  pendingMouseInputs.clear();
  preview.close();
}

function hasExternalEngine() {
  return Boolean(engineChoice);
}

function agentEngine() {
  return engineChoice;
}

function externalEngineIsSession() {
  return !!engineChoice && require('./agent-browser-engines').isSession(engineChoice);
}

function showAgentSurface(tab) {
  if (!viewport.docked && !controlIsHeld(tabs.get(activeTab))) activeTab = tab.id;
  notify('agent-open');
}

module.exports = {
  AGENT_TAB,
  tabs,
  pendingMouseInputs,
  noteUserInput,
  assertInteraction,
  userControlError,
  userBusyError,
  busyRemaining,
  controlIsHeld,
  acquireAgent,
  agentSurface,
  bindAgentSurface,
  tabContents,
  state,
  notify,
  tabEntry,
  setUserControl,
  handoverPending,
  waitForHandover,
  agentTab,
  current,
  approvalContext,
  clearProfileStorage,
  reloadPreview,
  USER_CONTROL_ERROR,
  USER_BUSY_ERROR,
  USER_TAB,
  release,
  closeConversationSurface,
  clampBounds,
  dock,
  allowAgent,
  resetUserActivity,
  activateTab,
  engines,
  setEngine,
  sessionOpenContext,
  newTab,
  closeTab,
  navigate,
  openHtml,
  openPage,
  openDocument,
  capture,
  inspect,
  close,
  hasExternalEngine,
  agentEngine,
  externalEngineIsSession,
  showAgentSurface,
};
