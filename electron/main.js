try {
  require('node:module').enableCompileCache();
} catch { console.warn('No se pudo activar la caché de compilación.'); }

const { app, Menu, ipcMain, Tray } = require('electron');
const webhookCommand = app.isPackaged ? 1 : 2;
if (process.argv[webhookCommand] === '--agent-webhook-post') {
  require('./agent-webhook').runClient(app, process.argv[webhookCommand + 1], process.argv[webhookCommand + 2]);
  return;
}
const { createWindow } = require('./window-manager');
const { raceTimeout } = require('./async-utils');
const { startPythonBackend, killPython } = require('./backend-spawner');
const {
  appendLogEvent,
  appendLogLine,
  cleanStaleTempDirs,
  flushLogQueue,
  flushLogQueueSync,
  initAppLogs,
  installConsoleLogTee,
  setAppContext,
} = require('./app-log');

installConsoleLogTee();

process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason);
  console.warn('[main] Unhandled rejection caught:', message);
  try {
    appendLogEvent('ERROR', 'app.unhandled_rejection', {
      component: 'electron',
      outcome: 'failed',
      reason: reason instanceof Error && reason.name ? reason.name : 'unhandled_rejection',
      message,
    });
  } catch { process.emitWarning('Falló la escritura del registro de Electron.'); }
});

process.on('uncaughtException', async (err) => {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.error('[main] Uncaught exception:', message);
  try {
    appendLogEvent('ERROR', 'app.uncaught_exception', {
      component: 'electron',
      outcome: 'failed',
      reason: err instanceof Error && err.name ? err.name : 'uncaught_exception',
      message,
    });
  } catch { process.emitWarning('Falló la escritura del registro de Electron.'); }
  await raceTimeout(flushLogQueue(), 1_000, () => {});
  try {
    flushLogQueueSync();
  } catch { process.emitWarning('Falló la escritura del registro de Electron.'); }
  process.exit(1);
});

app.on('child-process-gone', (_event, details) => {
  try {
    if (details && details.type === 'Tab') return;
    appendLogEvent('ERROR', 'renderer.lifecycle', {
      component: 'electron',
      outcome: 'failed',
      reason: 'child_process_gone',
      message: `type=${details && details.type ? details.type : 'unknown'} reason=${details && details.reason ? details.reason : 'unknown'} exit_code=${details && Number.isInteger(details.exitCode) ? details.exitCode : 'unknown'}`,
    });
  } catch { process.emitWarning('Falló la escritura del registro de Electron.'); }
});

const isDev = !app.isPackaged;
const ownsRuntime = app.requestSingleInstanceLock();
if (!ownsRuntime) app.quit();

const BACKEND_MEMORY_PRESSURE_BYTES = 1024 ** 3;
const STARTUP_HEADROOM_BYTES = 256 * 1024 ** 2;
if (ownsRuntime && process.platform === 'win32') {
  try {
    const available = require('node:os').freemem();
    if (available < BACKEND_MEMORY_PRESSURE_BYTES + STARTUP_HEADROOM_BYTES) {
      app.disableHardwareAcceleration();
    }
  } catch (err) {
    console.warn('[main] No se pudo ajustar la aceleración gráfica al iniciar.', err);
  }
}

if (ownsRuntime) {
  try {
    setAppContext({ appVersion: app.getVersion() });
    const logsDir = initAppLogs();
    appendLogLine('INFO', `[main] app started (logs_dir=${logsDir})`);
    appendLogEvent('INFO', 'app.started', { component: 'electron' });
  } catch (err) {
    console.warn('[main] log init failed:', err && err.message);
  }
  startPythonBackend(isDev)
    .then(() => app.whenReady())
    .then(() => {
      if (_shutdownStarted) return;
      const timer = setTimeout(() => {
        restoreAgentOnStartup()
          .catch((err) => console.warn('[main] deferred agent runtime open failed:', err && err.message));
      }, AGENT_RUNTIME_OPEN_DELAY_MS);
      if (timer.unref) timer.unref();
    })
    .catch((err) => {
      console.error('[main] startPythonBackend threw:', err);
    });
}

let _tray = null;

function _showMainWindow() {
  let win = require('./window-manager').getMainWindow();
  if (!win || win.isDestroyed()) {
    createWindow(isDev);
    _installWindowCloseGuard();
    win = require('./window-manager').getMainWindow();
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

app.on('second-instance', _showMainWindow);
const { isTrustedRendererFrame } = require('./renderer-trust');
const AGENT_RUNTIME_OPEN_DELAY_MS = 20_000;
const CANVAS_ASSET_GC_INITIAL_DELAY_MS = 45_000;
const CANVAS_ASSET_GC_INTERVAL_MS = 6 * 60 * 60 * 1000;

async function restoreAgentOnStartup() {
  const dir = require('./canvas-assets').antaresUserData('ai-agent');
  const { hasAgentData } = require('./agent-import');
  if (await hasAgentData(dir) && !_shutdownStarted) await require('./agent-runtime').open();
}

function runCanvasAssetGc() {
  try {
    const { gcOrphanCanvasAssets } = require('./canvas-assets');
    return gcOrphanCanvasAssets()
      .then((r) => {
        if (r.removed > 0) {
          appendLogLine('INFO', `[main] canvas asset GC removed=${r.removed} kept_refs=${r.kept}`);
        }
      })
      .catch((err) => {
        console.warn('[main] canvas asset GC failed:', err && err.message);
      });
  } catch (err) {
    console.warn('[main] canvas asset GC unavailable:', err && err.message);
    return Promise.resolve();
  }
}

const { registerIpcHandlers } = require('./ipc-router');
const { registerRendererObservability } = require('./renderer-observability');
registerRendererObservability(ipcMain);
registerIpcHandlers();
require('./agent-preview').registerPageScheme();

app.whenReady().then(async () => {
  if (!ownsRuntime) return;
  require('./agent-preview').installPageProtocol();
  const housekeepingTimer = setTimeout(() => {
    try {
      const removedTemp = cleanStaleTempDirs();
      if (removedTemp > 0) appendLogLine('INFO', `[main] stale temp dirs removed=${removedTemp}`);
    } catch (err) {
      console.warn('[main] temp cleanup failed:', err && err.message);
    }
  }, 20_000);
  if (housekeepingTimer.unref) housekeepingTimer.unref();
  Menu.setApplicationMenu(null);
  createWindow(isDev);
  _installWindowCloseGuard();
  _tray = new Tray(require('node:path').join(__dirname, '..', 'assets', 'icon.ico'));
  _tray.setToolTip('Antares');
  _tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Mostrar Antares', click: _showMainWindow },
      { type: 'separator' },
      { label: 'Salir', click: () => app.quit() },
    ]),
  );
  _tray.on('double-click', _showMainWindow);
  const canvasAssetGcInitialTimer = setTimeout(runCanvasAssetGc, CANVAS_ASSET_GC_INITIAL_DELAY_MS);
  canvasAssetGcInitialTimer.unref?.();
  const canvasAssetGcTimer = setInterval(runCanvasAssetGc, CANVAS_ASSET_GC_INTERVAL_MS);
  canvasAssetGcTimer.unref?.();
  try {
    const { setupAutoUpdater } = require('./auto-updater');
    setupAutoUpdater(isDev, { flushCanvasBeforeQuit: _flushCanvasBeforeQuit });
  } catch (err) {
    console.warn('[main] setupAutoUpdater threw:', err && err.message);
  }
});

let _shutdownStarted = false;
let _isQuittingDeferred = false;
let _allowQuit = false;
let _canvasFlushResolver = null;
function _shutdownOnce(backendGraceMs) {
  if (_shutdownStarted) return;
  _shutdownStarted = true;
  if (!ownsRuntime) return;
  if (_tray) {
    _tray.destroy();
    _tray = null;
  }
  appendLogLine('INFO', '[main] app quit');
  appendLogEvent('INFO', 'app.shutdown', { component: 'electron' });
  try {
    const { cleanupAutoSync } = require('./autoimg-sync-engine');
    cleanupAutoSync();
  } catch (err) {
    console.warn('[main] cleanupAutoSync threw during shutdown:', err && err.message);
  }
  try {
    const { cleanupAutoUpdater } = require('./auto-updater');
    cleanupAutoUpdater();
  } catch (err) {
    console.warn('[main] cleanupAutoUpdater threw during shutdown:', err && err.message);
  }
  try {
    require('./agent-runtime')
      .shutdown()
      .catch(() => console.warn('No se pudo completar el cierre del agente.'));
  } catch (err) {
    console.warn('[main] agent runtime shutdown threw:', err && err.message);
  }
  let stopping;
  try {
    stopping = killPython(backendGraceMs);
  } catch (err) {
    console.warn('[main] killPython threw during shutdown:', err && err.message);
  }
  try {
    flushLogQueueSync();
  } catch { process.emitWarning('Falló la escritura del registro de Electron.'); }
  return stopping;
}

function _installWindowCloseGuard() {
  const { getMainWindow } = require('./window-manager');
  const win = getMainWindow();
  if (win && typeof win.on === 'function' && !win.isDestroyed()) {
    win.on('close', (event) => {
      if (_allowQuit || _shutdownStarted) return;
      event.preventDefault();
      if (_tray && !_isQuittingDeferred) {
        win.hide();
        return;
      }
      if (_isQuittingDeferred) return;
      _isQuittingDeferred = true;
      void _flushCanvasAndQuit(win);
    });
  }
}

ipcMain.handle('canvas-flush-ack', async (event, saved) => {
  let trustedSender = false;
  try {
    const { getMainWindow } = require('./window-manager');
    const win = getMainWindow();
    const senderWin = win && !win.isDestroyed() ? win : null;
    trustedSender = isTrustedRendererFrame(event, senderWin, isDev);
    if (!trustedSender) {
      appendLogEvent('WARN', 'app.flush-ack-rejected', { component: 'electron', reason: 'untrusted_sender' });
    }
  } catch {
    appendLogEvent('ERROR', 'app.flush-ack-rejected', { component: 'electron', reason: 'sender_validation_failed' });
  }
  if (!trustedSender || (saved !== undefined && typeof saved !== 'boolean')) return { ok: false };
  if (_canvasFlushResolver) {
    const resolve = _canvasFlushResolver;
    _canvasFlushResolver = null;
    resolve(saved === false ? 'save_failed' : true);
  }
  return { ok: true };
});

if (typeof ipcMain.on === 'function') {
  ipcMain.on('register-file-input-path', (event, payload) => {
    try {
      const { getMainWindow, getFileInputNonce } = require('./window-manager');
      const win = getMainWindow();
      if (!isTrustedRendererFrame(event, win, isDev)) {
        appendLogEvent('WARN', 'security.rejected', {
          component: 'electron',
          outcome: 'rejected',
          reason: 'untrusted_sender',
          method: 'register-file-input-path',
        });
        return;
      }
      const nonce = typeof getFileInputNonce === 'function' ? getFileInputNonce() : null;
      const rawPath = payload && typeof payload === 'object' ? payload.path : null;
      if (!nonce || !rawPath || payload.nonce !== nonce) {
        appendLogEvent('WARN', 'security.rejected', {
          component: 'electron',
          outcome: 'rejected',
          reason: 'invalid_file_input_nonce',
          method: 'register-file-input-path',
        });
        return;
      }
      const { registerFileInputPath } = require('./dialog-handlers');
      registerFileInputPath(rawPath);
    } catch (err) {
      console.warn('[main] register-file-input-path failed:', err && err.message);
    }
  });
}

const CANVAS_FLUSH_TIMEOUT_MS = 310000;

async function _cleanupStagedFiles() {
  try {
    const { cleanupAllStaged } = require('./file-capabilities');
    await cleanupAllStaged();
  } catch (err) {
    console.warn('[main] cleanupAllStaged failed:', err?.message);
  }
}

async function _flushCanvasBeforeQuit(win) {
  if (!win || win.isDestroyed()) return false;
  const flushPromise = new Promise((resolve) => {
    let settled = false;
    const webContents = win.webContents;
    function settle(ok) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      _canvasFlushResolver = null;
      try {
        webContents.removeListener('render-process-gone', onRendererGone);
        webContents.removeListener('destroyed', onRendererGone);
      } catch { console.warn('No se pudo desconectar el observador de la ventana.'); }
      resolve(ok);
    }
    const onRendererGone = () => {
      appendLogEvent('WARN', 'app.flush-aborted', { component: 'electron', reason: 'renderer_gone' });
      settle('renderer_gone');
    };
    const timer = setTimeout(() => {
      appendLogEvent('WARN', 'app.flush-timeout', { component: 'electron', timeout_ms: CANVAS_FLUSH_TIMEOUT_MS });
      settle(false);
    }, CANVAS_FLUSH_TIMEOUT_MS);
    _canvasFlushResolver = (result) => settle(result);
    if (webContents && typeof webContents.once === 'function') {
      webContents.once('render-process-gone', onRendererGone);
      webContents.once('destroyed', onRendererGone);
    }
    try {
      webContents.send('ipc-notify', 'app.flush-canvas-before-quit', {});
    } catch {
      settle(false);
    }
  });
  const result = await flushPromise;
  _canvasFlushResolver = null;
  if (result === true) appendLogEvent('INFO', 'app.flush-acked', { component: 'electron' });
  return result;
}

function canQuitAfterFlush(result) {
  return result === true || result === 'renderer_gone';
}

async function _flushCanvasAndQuit(win) {
  try {
    const saved = win && !win.isDestroyed() ? await _flushCanvasBeforeQuit(win) : 'renderer_gone';
    if (!canQuitAfterFlush(saved)) {
      _isQuittingDeferred = false;
      appendLogEvent('WARN', 'app.flush-aborted', { component: 'electron', reason: String(saved) });
      win.show?.();
      return;
    }
  } catch (err) {
    console.warn('[main] canvas flush before quit failed:', err && err.message);
    _isQuittingDeferred = false;
    return;
  }
  if (win && !win.isDestroyed()) {
    try {
      win.destroy();
    } catch { console.warn('No se pudo destruir la ventana al salir.'); }
  }
  await _cleanupStagedFiles();
  await _shutdownOnce(2500);
  await raceTimeout(flushLogQueue(), 5_000, () => {});
  _allowQuit = true;
  app.quit();
}

app.on('before-quit', (event) => {
  if (!ownsRuntime) {
    _allowQuit = true;
    return;
  }
  if (_allowQuit) return;
  if (_isQuittingDeferred) {
    event.preventDefault();
    return;
  }
  const { getMainWindow } = require('./window-manager');
  const win = getMainWindow();
  if (win && !win.isDestroyed() && !_shutdownStarted) {
    event.preventDefault();
    _isQuittingDeferred = true;
    return _flushCanvasAndQuit(win);
  }
  _allowQuit = true;
  void (async () => {
    await _cleanupStagedFiles();
    _shutdownOnce();
  })();
});
app.on('will-quit', () => _shutdownOnce());
process.on('exit', () => _shutdownOnce());
process.on('SIGINT', () => {
  _shutdownOnce();
  process.exit(0);
});
process.on('SIGTERM', () => {
  _shutdownOnce();
  process.exit(0);
});

app.on('window-all-closed', () => {
  if (!_tray && process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (ownsRuntime) _showMainWindow();
});
