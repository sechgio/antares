'use strict';

const path = require('node:path');
const {
  redactUrlSecrets,
  browserError,
  isWeb,
  publicWebUrl,
  isPublicResolution,
  siteUserAgent,
  requestAllowed,
} = require('./agent-browser-url');
const { LOAD_TIMEOUT_MS } = require('./agent-browser-page');

const PARTITION = 'persist:antares-agent-browser';
const USER_PARTITION = 'persist:antares-agent-user';
// Sin el prefijo persist: Electron guarda la partición solo en memoria.
const EPHEMERAL_PREFIX = 'antares-agent-ephemeral-';
const MAX_EPHEMERAL_SESSIONS = 3;
const BROWSER_MODES = new Set(['ephemeral', 'persistent']);

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;

const barrierSessions = new Set();
const closingViews = new Map();
const profileCleanup = new Map();
let downloadSlot = null;

const ephemeral = new Map();
const sessionModes = new Map();
let ephemeralSeq = 0;

function resolveMode(requested, profileMode) {
  const profile = BROWSER_MODES.has(profileMode) ? profileMode : 'auto';
  if (requested !== undefined && !BROWSER_MODES.has(requested)) {
    throw browserError('El modo del navegador debe ser ephemeral o persistent', 'BROWSER_MODE', { recoverable: true });
  }
  if (profile === 'ephemeral' && requested === 'persistent') {
    throw browserError(
      'El perfil de este agente solo usa el navegador efímero; pide al usuario que cambie el modo del navegador del perfil',
      'BROWSER_MODE',
      { recoverable: true },
    );
  }
  return requested || (profile === 'persistent' ? 'persistent' : 'ephemeral');
}

function profileKeyFor(profileId) {
  if (!profileId) return null;
  if (profileId.length < 64 && !/[^a-z0-9-]/.test(profileId) && !['browser', 'user'].includes(profileId)) {
    return profileId;
  }
  return require('node:crypto').createHash('sha256').update(profileId).digest('hex');
}

function persistentPartition(profileKey) {
  return profileKey ? `persist:antares-agent-${profileKey}` : PARTITION;
}

function agentPartition(sessionId, requested, profileMode, profileKey) {
  const mode =
    requested === undefined && sessionModes.has(sessionId)
      ? sessionModes.get(sessionId)
      : resolveMode(requested, profileMode);
  if (mode !== 'ephemeral') {
    sessionModes.set(sessionId, mode);
    return persistentPartition(profileKey);
  }
  let partition = ephemeral.get(sessionId);
  if (!partition) {
    if (ephemeral.size >= MAX_EPHEMERAL_SESSIONS) {
      throw browserError(
        `Ya hay ${MAX_EPHEMERAL_SESSIONS} sesiones efímeras del navegador abiertas; espera a que terminen esas tareas`,
        'EPHEMERAL_LIMIT',
        { retryable: false, recoverable: true },
      );
    }
    partition = `${EPHEMERAL_PREFIX}${String(sessionId)
      .replace(/[^A-Za-z0-9_-]/g, '_')
      .slice(0, 64)}-${++ephemeralSeq}`;
    ephemeral.set(sessionId, partition);
  }
  sessionModes.set(sessionId, mode);
  return partition;
}

function dropAgentView(tab) {
  if (tab.view) {
    if (alive(tab.parent)) tab.parent.contentView.removeChildView(tab.view);
    const contents = tab.view.webContents;
    if (alive(contents)) {
      const partition = tab.partition;
      const closed = new Promise((resolve) => contents.once('destroyed', resolve));
      const pending = Promise.all([closingViews.get(partition), closed]);
      closingViews.set(partition, pending);
      pending.then(() => {
        if (closingViews.get(partition) === pending) closingViews.delete(partition);
      });
      contents.close();
    }
  }
  tab.view = null;
  tab.parent = null;
}

// Cierra la vista, borra cookies, almacenamiento y caché de la partición efímera de la sesión y la libera.
// Si el usuario tiene el control de esa pestaña, la tarea sigue abierta hasta que lo devuelva.
function disposeEphemeral(sessionId, tab, force = false) {
  const partition = ephemeral.get(sessionId);
  const onTab = !!partition && !!tab && tab.partition === partition;
  if (!partition || (!force && onTab && tab.userControl)) return;
  ephemeral.delete(sessionId);
  sessionModes.delete(sessionId);
  if (onTab) {
    dropAgentView(tab);
    tab.partition = null;
    tab.userControl = false;
    tab.lastUserInputAt = 0;
  }
  if (downloadSlot?.partition === partition) downloadSlot.cancel();
  const ses = sessionCache.get(partition);
  sessionCache.delete(partition);
  barrierSessions.delete(partition);
  if (!ses) return;
  for (const clear of [() => ses.clearStorageData(), () => ses.clearCache()]) {
    try {
      Promise.resolve(clear()).catch(() => {});
    } catch {}
  }
}

const sessionCache = new Map();

function matchesDownload(slot, partition, item, contents) {
  return !contents && slot?.partition === partition && !slot.item && item.getURLChain()[0] === slot.url;
}

function tabForRequest(tabs, webContentsId) {
  if (!Number.isInteger(webContentsId)) return undefined;
  return [...tabs.values()].find((tab) => tab.view?.webContents.id === webContentsId);
}

function prepareSession(electron, partition, tabs) {
  let ses = sessionCache.get(partition);
  if (!ses) ses = electron.session.fromPartition(partition);
  if (barrierSessions.has(partition)) return ses;
  require('./agent-preview').installPageProtocol(ses);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setUserAgent(siteUserAgent(ses.getUserAgent()));
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'file:///*'] },
    (details, callback) => {
      const pageTab = tabForRequest(tabs, details.webContentsId);
      const decision = requestAllowed(
        details.url,
        pageTab ? pageTab.view.webContents.getURL() : '',
        details.resourceType === 'mainFrame',
        pageTab?.sessionId,
      );
      if (typeof decision === 'boolean') return callback({ cancel: !decision });
      decision.then((allowed) => callback({ cancel: !allowed }));
    },
  );
  ses.on('will-download', (event, item, contents) => {
    const slot = downloadSlot;
    if (!matchesDownload(slot, partition, item, contents)) {
      event.preventDefault();
      item.cancel();
      return;
    }
    slot.item = item;
    clearTimeout(slot.timeout);
    const name = downloadName(item.getFilename());
    const target = path.join(slot.dir, `${require('node:crypto').randomUUID().slice(0, 8)}-${name}`);
    item.setSavePath(target);
    const tooLarge = () => Math.max(item.getTotalBytes(), item.getReceivedBytes()) > MAX_DOWNLOAD_BYTES;
    item.on('updated', () => {
      if (tooLarge()) item.cancel();
    });
    item.once('done', (_event, state) => {
      const completed = state === 'completed' && !tooLarge();
      slot.settle(
        completed
          ? null
          : new Error(
              tooLarge()
                ? `El archivo excede el límite de ${Math.round(MAX_DOWNLOAD_BYTES / (1024 * 1024))} MB`
                : 'La descarga no se completó',
            ),
        completed ? { saved_path: target, filename: name, bytes: item.getReceivedBytes() } : null,
      );
    });
  });
  sessionCache.set(partition, ses);
  barrierSessions.add(partition);
  return ses;
}

function downloadName(value) {
  const name = String(value || '')
    .trim()
    .slice(0, 120)
    .replace(/[<>:"/\\|?*\x00]/g, '_');
  return name && name !== '.' && name !== '..' ? name : 'archivo';
}

function downloadTarget(raw) {
  const url = String(raw || '').trim();
  if (!isWeb(url)) throw new Error('Indica la dirección http(s) del archivo');
  publicWebUrl(url);
  const target = new URL(url);
  target.hash = '';
  return target;
}

function downloadContext(raw) {
  const target = downloadTarget(raw);
  const targetDigest = require('node:crypto').createHash('sha256').update(target.href).digest('hex');
  target.username = '';
  target.password = '';
  const policy = require('./agent-browser-policy');
  const domain = policy.hostOf(target.href);
  return {
    page_url: redactUrlSecrets(target.href),
    domain,
    policy_blocked: policy.isBlocked(domain),
    target_digest: targetDigest,
  };
}

async function startDownload(raw, drafts, partition, sessionId, signal, profileKey, tabs) {
  if (!drafts) throw new Error('Los borradores requieren una conversación');
  const url = downloadTarget(raw).href;
  const policy = require('./agent-browser-policy');
  if (policy.isBlocked(policy.hostOf(url))) {
    throw new Error('Dominio bloqueado por la política del navegador del agente');
  }
  if (!(await isPublicResolution(url))) {
    throw new Error('El navegador de Agent no accede a direcciones locales ni de la red privada');
  }
  signal?.throwIfAborted();
  if (profileCleanup.has(profileKey)) await profileCleanup.get(profileKey);
  signal?.throwIfAborted();
  if (downloadSlot) throw browserError('Ya hay una descarga en curso en el navegador del agente', 'BROWSER_BUSY');
  const slot = { dir: drafts, url, partition, sessionId };
  slot.wait = new Promise((resolve, reject) => {
    slot.settle = (error, saved) => {
      clearTimeout(slot.timeout);
      signal?.removeEventListener('abort', slot.cancel);
      if (downloadSlot === slot) downloadSlot = null;
      error ? reject(error) : resolve(saved);
    };
    slot.cancel = () => {
      slot.settle(new Error('La tarea terminó antes de completar la descarga'), null);
      slot.item?.cancel();
    };
  });
  downloadSlot = slot;
  signal?.addEventListener('abort', slot.cancel, { once: true });
  slot.timeout = setTimeout(() => {
    if (downloadSlot === slot) slot.settle(new Error('La descarga no comenzó; comprueba la dirección'), null);
  }, LOAD_TIMEOUT_MS);
  try {
    prepareSession(require('electron'), partition, tabs).downloadURL(slot.url);
  } catch (error) {
    slot.settle(error, null);
  }
  return slot.wait;
}

function alive(item) {
  return !!item && !item.isDestroyed();
}

function ephemeralPartition(sessionId) {
  return ephemeral.get(sessionId) || null;
}

function sessionForPartition(partition) {
  return sessionCache.get(partition) || null;
}

function waitForClosingPartition(partition) {
  return Promise.resolve(closingViews.get(partition));
}

function cancelPartitionDownload(partition) {
  if (downloadSlot?.partition === partition) downloadSlot.cancel();
}

function cancelSessionDownload(sessionId) {
  if (downloadSlot && downloadSlot.sessionId === sessionId) downloadSlot.cancel();
}

function closePartitions(tab) {
  downloadSlot?.cancel();
  for (const sessionId of [...ephemeral.keys()]) disposeEphemeral(sessionId, tab, true);
  sessionModes.clear();
}

function discardPartition(sessionId, tab) {
  disposeEphemeral(sessionId, tab, true);
  sessionModes.delete(sessionId);
}

module.exports = {
  PARTITION,
  USER_PARTITION,
  dropAgentView,
  disposeEphemeral,
  discardPartition,
  prepareSession,
  alive,
  agentPartition,
  startDownload,
  EPHEMERAL_PREFIX,
  MAX_EPHEMERAL_SESSIONS,
  profileKeyFor,
  persistentPartition,
  profileCleanup,
  ephemeralPartition,
  sessionForPartition,
  waitForClosingPartition,
  cancelPartitionDownload,
  downloadContext,
  cancelSessionDownload,
  closePartitions,
};
