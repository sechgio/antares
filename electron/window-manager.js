const { BrowserWindow, screen } = require('electron');
const path = require('path');
const { randomUUID } = require('crypto');
const { appendLogEvent } = require('./app-log');

let mainWindow = null;
let _isDev = false;
let _fileInputNonce = null;

function _resolvePinnedSupabaseHost() {
  const raw = process.env.ANTARES_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  if (!raw) return null;
  try {
    const url = new URL(String(raw).trim());
    const host = url.hostname;
    if (url.protocol === 'https:' && /(^|\.)supabase\.co$/i.test(host)) {
      return host;
    }
  } catch { console.warn('La URL de Supabase configurada no es válida.'); }
  return null;
}

function createWindow(isDev) {
  _isDev = !!isDev;
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.ico');

  const { PUBLIC_METHOD_NAMES: allowedNow } = require('../shared/ipc-method-catalog');
  const allowedList = [...allowedNow];
  const allowedMethodsArg = `--allowed-ipc-methods=${JSON.stringify(allowedList)}`;
  const isPackagedArg = `--app-is-packaged=${isDev ? '0' : '1'}`;
  _fileInputNonce = randomUUID();
  const fileInputNonceArg = `--file-input-nonce=${_fileInputNonce}`;

  mainWindow = new BrowserWindow({
    width,
    height,
    show: false,
    frame: false,
    backgroundColor: '#FCFCFC',
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [allowedMethodsArg, isPackagedArg, fileInputNonceArg],
    },
  });

  const cspHardening = "; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  const pinnedSupabaseHost = _resolvePinnedSupabaseHost();
  const buildCsp = (policy) => {
    const pinned = pinnedSupabaseHost ? policy.replace(/\*\.supabase\.co/g, pinnedSupabaseHost) : policy;
    return pinned + cspHardening;
  };

  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    if (require('./agent-preview').isPage(details.url)) {
      return callback({ responseHeaders: details.responseHeaders });
    }
    const previewOrigin = require('./agent-preview').originUrl();
    const previewFrameSrc = `${previewOrigin || 'http://127.0.0.1:*'} antares-page:`;
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          isDev
            ? buildCsp(
                `default-src 'self' http://localhost:5173; frame-src 'self' http://localhost:5173 ${previewFrameSrc}; script-src 'self' http://localhost:5173 'unsafe-inline'; style-src 'self' 'unsafe-inline' http://localhost:5173 https://fonts.googleapis.com; img-src 'self' data: blob: http://localhost:5173 https://assets.petdex.dev https://icons.duckduckgo.com; https://icons.duckduckgo.com; font-src 'self' http://localhost:5173 https://fonts.gstatic.com; media-src https:; connect-src 'self' http://localhost:5173 ws://localhost:5173 wss://*.supabase.co https://*.supabase.co https://fonts.googleapis.com https://fonts.gstatic.com https://petdex.dev https://assets.petdex.dev https://*.api.radio-browser.info https://*.audius.co https://stream.nightride.fm https://media01.gamingnow.net:8010 https://itunes.apple.com https://musicbrainz.org https://api.jamendo.com https://archive.org https://ice6.somafm.com`,
              )
            : buildCsp(
                `default-src 'self'; frame-src 'self' ${previewFrameSrc}; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https://assets.petdex.dev https://icons.duckduckgo.com; font-src 'self' https://fonts.gstatic.com; media-src https:; connect-src 'self' wss://*.supabase.co https://*.supabase.co https://fonts.googleapis.com https://fonts.gstatic.com https://petdex.dev https://assets.petdex.dev https://*.api.radio-browser.info https://*.audius.co https://stream.nightride.fm https://media01.gamingnow.net:8010 https://itunes.apple.com https://musicbrainz.org https://api.jamendo.com https://archive.org https://ice6.somafm.com`,
              ),
        ],
      },
    });
  });

  const allowedPermissions = new Set(['media', 'clipboard-sanitized-write']);
  const { isTrustedRendererUrl } = require('./renderer-trust');
  const isTrustedMainFrame = (webContents, details) => {
    if (details?.isMainFrame !== true || !webContents || webContents.isDestroyed?.()) return false;
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (webContents.id !== mainWindow.webContents.id) return false;
    return isTrustedRendererUrl(String(webContents.getURL() || ''), isDev);
  };
  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(isTrustedMainFrame(webContents, details) && allowedPermissions.has(permission));
  });
  mainWindow.webContents.session.setPermissionCheckHandler(
    (webContents, permission, _origin, details) => isTrustedMainFrame(webContents, details) && allowedPermissions.has(permission),
  );

  mainWindow.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    const referer = requestHeaders.Referer ?? requestHeaders.referer;
    if (referer) {
      try {
        if (new URL(referer).host !== new URL(details.url).host) {
          delete requestHeaders.Referer;
          delete requestHeaders.referer;
        }
      } catch {
        delete requestHeaders.Referer;
        delete requestHeaders.referer;
        console.warn('Se retiró una referencia de origen inválida.');
      }
    }
    callback({ requestHeaders });
  });

  mainWindow.webContents.setBackgroundThrottling(false);

  const htmlPath = path.join(__dirname, '..', 'frontend', 'dist', 'index.html');
  let loadFailureRecoveryAttempts = 0;
  const loadMainWindowContent = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve();
    return isDev ? mainWindow.loadURL('http://localhost:5173') : mainWindow.loadFile(htmlPath);
  };
  const showLoadFailurePage = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const html =
      '<!doctype html><meta charset="utf-8"><title>Antares</title>' +
      '<style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;display:grid;place-items:center;height:100vh;margin:0;text-align:center}main{max-width:34rem;padding:2rem}h1{font-size:1.35rem}p{color:#94a3b8}</style>' +
      '<main><h1>Antares no pudo cargar la aplicación</h1><p>Pulsa Ctrl+R para reintentar o reinicia Antares.</p></main>';
    void mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => console.warn('No se pudo mostrar el error de inicio de la ventana.'));
  };

  mainWindow.webContents.on('render-process-gone', (_event, details = {}) => {
    appendLogEvent('ERROR', 'renderer.lifecycle', {
      component: 'renderer',
      outcome: 'failed',
      reason: details.reason || 'render_process_gone',
      message: `exit_code=${Number.isInteger(details.exitCode) ? details.exitCode : 'unknown'}`,
    });
  });
  mainWindow.webContents.on('unresponsive', () => {
    appendLogEvent('WARN', 'renderer.lifecycle', {
      component: 'renderer',
      outcome: 'degraded',
      reason: 'unresponsive',
    });
  });
  mainWindow.webContents.on('responsive', () => {
    appendLogEvent('INFO', 'renderer.lifecycle', {
      component: 'renderer',
      outcome: 'success',
      reason: 'responsive',
    });
  });
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    appendLogEvent('ERROR', 'renderer.lifecycle', {
      component: 'renderer',
      outcome: 'failed',
      reason: 'load_failed',
      error_code: String(errorCode),
      message: errorDescription || 'renderer load failed',
    });
    if (!isMainFrame || errorCode === -3 || !mainWindow || mainWindow.isDestroyed()) return;

    mainWindow.show();
    if (loadFailureRecoveryAttempts < 1) {
      loadFailureRecoveryAttempts += 1;
      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        void loadMainWindowContent().catch(() => {
          showLoadFailurePage();
        });
      }, 250);
    } else {
      showLoadFailurePage();
    }
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (input.type !== 'keyDown') return;
    if (String(input.key || '').toLowerCase() !== 'r' || !(input.control || input.meta)) return;
    if (!String(mainWindow.webContents.getURL() || '').startsWith('data:')) return;
    event.preventDefault();
    void loadMainWindowContent().catch(() => showLoadFailurePage());
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return { action: 'deny' };
    }
    if (parsed.protocol === 'https:') {
      require('electron')
        .shell.openExternal(url)
        .catch(() => console.warn('No se pudo abrir el enlace en el navegador externo.'));
    } else {
      appendLogEvent('WARN', 'security.rejected', {
        component: 'window',
        outcome: 'rejected',
        reason: parsed.protocol === 'http:' ? 'external_cleartext' : 'external_scheme',
        method: 'window_open',
      });
    }
    return { action: 'deny' };
  });

  require('./agent-living-ui').protect(mainWindow.webContents);
  mainWindow.webContents.on('will-navigate', (event) => {
    if (!isTrustedRendererUrl(event.url, isDev)) event.preventDefault();
  });

  mainWindow.webContents.on('will-redirect', (event) => {
    if (isTrustedRendererUrl(event.url, isDev)) return;
    event.preventDefault();
    appendLogEvent('WARN', 'security.rejected', {
      component: 'window',
      outcome: 'rejected',
      reason: 'main_frame_redirect_off_origin',
      method: 'will-redirect',
    });
  });

  mainWindow.webContents.on('did-finish-load', () => {
    loadFailureRecoveryAttempts = 0;
  });

  const loadWatchdog = setTimeout(() => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isVisible()) return;
    appendLogEvent('WARN', 'renderer.lifecycle', {
      component: 'renderer',
      outcome: 'degraded',
      reason: 'ready_to_show_timeout',
    });
    mainWindow.show();
    if (!mainWindow.webContents.isLoadingMainFrame()) showLoadFailurePage();
  }, 20_000);

  void loadMainWindowContent().catch(() => {
    showLoadFailurePage();
  });
  if (isDev && !require('electron').app.isPackaged) {
    const contents = mainWindow.webContents;
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.key !== 'F12' || input.isAutoRepeat) return;
      event.preventDefault();
      contents.toggleDevTools();
    });
  }

  mainWindow.once('ready-to-show', () => {
    clearTimeout(loadWatchdog);
    appendLogEvent('INFO', 'renderer.lifecycle', {
      component: 'electron',
      outcome: 'success',
      reason: 'ready_to_show',
      duration_ms: Math.round(process.uptime() * 1000),
    });
    mainWindow.maximize();
    mainWindow.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function getMainWindow() {
  return mainWindow;
}
function getIsDev() {
  return _isDev;
}
function getFileInputNonce() {
  return _fileInputNonce;
}

module.exports = { createWindow, getMainWindow, getIsDev, getFileInputNonce };
